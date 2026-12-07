// Backup & restore. A backup is ONE zip file containing all your family's information
// (as readable data.json) plus every photo. Restoring puts anything that is missing back.
import { sb, state } from './db.js';
import { esc, toast } from './ui.js';
import { openSheet, choose } from './parts.js';
import { ZipWriter, readZip } from './zip.js';
import { thumbPath } from './photos.js';
import { APP_VERSION } from './config.js';

const FORMAT = 'family-planner-backup';
const LAST_KEY = 'fp-last-backup';

// Order matters when restoring: things that others point to come first.
const TABLES = [
  ['profiles', 'family profiles'],
  ['shopping_categories', 'shopping categories'],
  ['shopping_items', 'shopping items'],
  ['events', 'events'],
  ['event_exceptions', 'changes to single repeats'],
  ['birthdays', 'birthdays'],
    ['interest_events', 'events you are interested in'],
  ['reminders', 'reminders'],
  ['tasks', 'to-dos'],
  ['notes', 'notes'],
  ['note_photos', 'note photos'],
];

async function fetchAll(table) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select('*').order('id').range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}

const dateStamp = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function saveFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------- Backup ----------
async function makeBackup(progress) {
  const tables = {};
  for (const [name, label] of TABLES) {
    progress(`Reading ${label}…`);
    tables[name] = await fetchAll(name);
  }
  const photoPaths = [...new Set([
    ...tables.note_photos.map((p) => p.storage_path),
    ...tables.birthdays.map((b) => b.photo_path).filter(Boolean),
  ])];

  const zip = new ZipWriter();
  zip.add('data.json', JSON.stringify({ format: FORMAT, version: 1, appVersion: APP_VERSION, exportedAt: new Date().toISOString(), tables, photos: photoPaths }, null, 1));
  zip.add('README.txt', [
    'Family Planner backup',
    `Made on ${new Date().toLocaleString()}.`,
    '',
    'data.json  - all your events, birthdays, reminders, to-dos, shopping and notes (readable text).',
    'photos/    - every photo, with a small thumbnail beside each one.',
    '',
    'To restore: open the app, go to Settings > Data & Storage > Backup & restore > Restore from a backup,',
    'and choose this file. Keep it somewhere safe, like Google Drive.',
  ].join('\n'));

  let missing = 0;
  let n = 0;
  for (const p of photoPaths) {
    n++;
    progress(`Saving photo ${n} of ${photoPaths.length}…`);
    for (const path of [p, thumbPath(p)]) {
      const { data, error } = await sb.storage.from('photos').download(path);
      if (error || !data) { missing++; continue; }
      zip.add(`photos/${path}`, new Uint8Array(await data.arrayBuffer()));
    }
  }
  progress('Building your file…');
  const blob = zip.finish();
  saveFile(blob, `family-planner-backup-${dateStamp()}.zip`);
  try { localStorage.setItem(LAST_KEY, new Date().toISOString()); } catch (e) { /* ignore */ }
  const items = Object.values(tables).reduce((s, r) => s + r.length, 0);
  return { items, photos: photoPaths.length, missing, mb: Math.max(0.1, blob.size / 1048576) };
}

// ---------- Restore ----------
const strip = (row) => { const { created_by, version, ...rest } = row; return rest; }; // let the database fill these in

async function readBackup(file) {
  let zip;
  try { zip = readZip(await file.arrayBuffer()); } catch (e) { throw new Error('notbackup'); }
  if (!zip.names.includes('data.json')) throw new Error('notbackup');
  let data;
  try { data = JSON.parse(await zip.text('data.json')); } catch (e) { throw new Error('notbackup'); }
  if (data.format !== FORMAT || !data.tables) throw new Error('notbackup');
  return { zip, data };
}

async function restore({ zip, data }, progress) {
  // Photos first, so no note ever points at a photo that isn't there yet.
  const files = zip.names.filter((n) => n.startsWith('photos/') && n.endsWith('.jpg'));
  let n = 0;
  for (const name of files) {
    n++;
    progress(`Restoring photo ${n} of ${files.length}…`);
    const bytes = await zip.bytes(name);
    const r = await sb.storage.from('photos').upload(name.slice('photos/'.length), new Blob([bytes], { type: 'image/jpeg' }), { contentType: 'image/jpeg', upsert: true, cacheControl: '31536000' });
    if (r.error) throw new Error(`photo: ${r.error.message}`);
  }

  const knownProfiles = new Set(state.profiles.map((p) => p.id));
  let rowsDone = 0;
  for (const [name, label] of TABLES) {
    const rows = data.tables[name] || [];
    if (!rows.length) continue;
    progress(`Restoring ${label}…`);
    if (name === 'profiles') {
      // Only names, emoji and colors come back. Logins are never touched.
      for (const p of rows) {
        if (!knownProfiles.has(p.id)) continue;
        const r = await sb.from('profiles').update({ display_name: p.display_name, emoji: p.emoji, color: p.color, sort_order: p.sort_order }).eq('id', p.id);
        if (r.error) throw new Error(`${label}: ${r.error.message}`);
        rowsDone++;
      }
      continue;
    }
    const clean = rows.map((row) => {
      const r = strip(row);
      if (name === 'notes' && r.color_profile_id && !knownProfiles.has(r.color_profile_id)) r.color_profile_id = null;
      return r;
    });
    for (let i = 0; i < clean.length; i += 200) {
      const r = await sb.from(name).upsert(clean.slice(i, i + 200), { onConflict: 'id' });
      if (r.error) throw new Error(`${label}: ${r.error.message}`);
    }
    rowsDone += clean.length;
  }
  return { rows: rowsDone, photos: files.filter((f) => !f.endsWith('_t.jpg')).length };
}

// ---------- Screen (opened from Settings) ----------
export function openBackupSheet() {
  const last = (() => { try { return localStorage.getItem(LAST_KEY); } catch (e) { return null; } })();
  const sheet = openSheet('Backup & restore', `
    <p class="hint">A backup is one file with everything: events, birthdays, reminders, to-dos, shopping, notes and all photos. It saves to your phone's Downloads. Keep a copy somewhere safe, like Google Drive.</p>
    <button class="btn" id="bk-make">Download a backup</button>
    <p class="hint" id="bk-last">${last ? 'Last backup from this phone: ' + esc(new Date(last).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })) : 'No backup made from this phone yet.'}</p>
    <hr style="border:0;border-top:1px solid var(--line);margin:18px 0">
    <p class="hint">Restoring puts back anything that is missing. Items that exist in both go back to how they were in the backup. Anything added after the backup was made stays.</p>
    <button class="btn ghost" id="bk-restore">Restore from a backup</button>
    <input type="file" id="bk-file" accept=".zip,application/zip" hidden>
    <p class="hint" id="bk-status" role="status" style="font-weight:600;min-height:1.4em"></p>`);
  const q = (s) => sheet.body.querySelector(s);
  const status = (msg, bad) => { const el = q('#bk-status'); el.textContent = msg; el.style.color = bad ? 'var(--danger)' : 'var(--text)'; };
  const lock = (on) => { q('#bk-make').disabled = on; q('#bk-restore').disabled = on; };

  q('#bk-make').addEventListener('click', async () => {
    lock(true);
    try {
      const r = await makeBackup(status);
      status(`Done. Saved ${r.items} items and ${r.photos} photo${r.photos === 1 ? '' : 's'} (${r.mb.toFixed(1)} MB) to your Downloads.${r.missing ? ` ${r.missing} photo file${r.missing === 1 ? ' was' : 's were'} not found and left out.` : ''}`);
      q('#bk-last').textContent = 'Last backup from this phone: today';
    } catch (e) { status("The backup didn't finish. Check your connection and try again.", true); }
    lock(false);
  });

  q('#bk-restore').addEventListener('click', () => q('#bk-file').click());
  q('#bk-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    lock(true);
    try {
      status('Reading the file…');
      const backup = await readBackup(file);
      const counts = TABLES.filter(([t]) => t !== 'profiles').map(([t, label]) => ({ label, n: (backup.data.tables[t] || []).length })).filter((c) => c.n);
      const when = backup.data.exportedAt ? new Date(backup.data.exportedAt).toLocaleString() : 'an unknown date';
      status('');
      const ok = await choose({
        title: 'Restore this backup?',
        message: `Made ${when}. It has ${counts.map((c) => `${c.n} ${c.label}`).join(', ') || 'no items'}, and ${(backup.data.photos || []).length} photos.`,
        choices: [{ label: 'Restore', value: true }],
      });
      if (!ok) { lock(false); return; }
      const r = await restore(backup, status);
      status(`Done. Restored ${r.rows} items and ${r.photos} photo${r.photos === 1 ? '' : 's'}. Reloading…`);
      toast('Restored.');
      setTimeout(() => location.reload(), 1200);
    } catch (err) {
      status(err.message === 'notbackup'
        ? "That doesn't look like a Family Planner backup file."
        : `The restore stopped partway (${err.message}). Nothing was deleted. You can try again.`, true);
      lock(false);
    }
  });
}
