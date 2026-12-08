// Notes: a simple shared blank page. Search, pin, family color, and photos.
import { sb, state } from './db.js';
import { esc, toast } from './ui.js';
import { openSheet, choose } from './parts.js';
import { linkify, extractLinks } from './links.js';
import { uploadPhoto, removePhotos, hydrateImages, openViewer, thumbPath, newId } from './photos.js';

// Styles for notes and photos.
if (typeof document !== 'undefined') {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = 'notes.css';
  document.head.appendChild(css);
}

const store = { notes: [], photos: [] };
const ui = { query: '' };
let host = null;

const conflict = () => Object.assign(new Error('conflict'), { conflict: true });
const rerender = () => { if (host && host.isConnected) renderNotes(host); };
const photosOf = (noteId) => store.photos.filter((p) => p.note_id === noteId);
const profileOf = (id) => state.profiles.find((p) => p.id === id);

function stamp(iso) {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric', hour: 'numeric', minute: '2-digit' });
}

// ---------- Data ----------
export async function loadNotes() {
  const [n, p] = await Promise.all([
    sb.from('notes').select('*').is('deleted_at', null),
    sb.from('note_photos').select('*').order('created_at'),
  ]);
  if (n.error) throw n.error;
  if (p.error) throw p.error;
  store.notes = n.data;
  store.photos = p.data;
}

export function subscribeNotes(onChange) {
  const reload = async () => { try { await loadNotes(); onChange(); } catch (e) { /* offline */ } };
  return sb.channel('notes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'notes' }, reload)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'note_photos' }, reload)
    .subscribe();
}

// ---------- Screen ----------
export function renderNotes(el) {
  // Keep what was being typed in the search box if a live update redraws the screen.
  const hadFocus = document.activeElement && document.activeElement.id === 'n-search';
  const caret = hadFocus ? document.activeElement.selectionStart : null;

  host = el;
  el.innerHTML = `
    <div class="n-search"><input id="n-search" type="search" placeholder="Search notes" autocomplete="off"></div>
    <div id="n-list"></div>
    <button class="fab" id="add-note" aria-label="New note">+</button>`;
  const input = el.querySelector('#n-search');
  input.value = ui.query;
  input.addEventListener('input', () => { ui.query = input.value; drawList(); });
  if (hadFocus) { input.focus(); if (caret != null) input.setSelectionRange(caret, caret); }
  el.querySelector('#add-note').addEventListener('click', () => openEditor(null));
  drawList();
}

function cardHTML(n) {
  const prof = n.color_profile_id ? profileOf(n.color_profile_id) : null;
  const photos = photosOf(n.id);
  const body = (n.body || '').trim();
  const preview = body.length > 400 ? linkify(body.slice(0, 400)) + '…' : linkify(body);
  const thumbs = photos.slice(0, 3).map((p) => `<img data-path="${esc(thumbPath(p.storage_path))}" alt="Photo">`).join('')
    + (photos.length > 3 ? `<span class="more">+${photos.length - 3}</span>` : '');
  return `<div class="note ${n.pinned ? 'pinned' : ''}" data-id="${n.id}" role="button" tabindex="0" style="--c:${prof ? esc(prof.color) : 'var(--neutral, #8b93a7)'}">
    <span class="note-bar"></span>
    <div class="note-main">
      ${n.title ? `<span class="note-title">${n.pinned ? '📌 ' : ''}${esc(n.title)}</span>` : (n.pinned ? '<span class="note-title">📌</span>' : '')}
      ${body ? `<span class="note-body">${preview}</span>` : ''}
      ${photos.length ? `<span class="note-thumbs">${thumbs}</span>` : ''}
      <span class="note-meta">${prof ? esc(prof.emoji) + ' ' : ''}Edited ${esc(stamp(n.updated_at))}</span>
    </div>
  </div>`;
}

function drawList() {
  const box = host.querySelector('#n-list');
  const q = ui.query.trim().toLowerCase();
  const match = (n) => !q || `${n.title || ''}\n${n.body || ''}`.toLowerCase().includes(q);
  const newest = (a, b) => b.updated_at.localeCompare(a.updated_at);
  const pinned = store.notes.filter((n) => n.pinned && match(n)).sort(newest);
  const rest = store.notes.filter((n) => !n.pinned && match(n)).sort(newest);

  if (!pinned.length && !rest.length) {
    box.innerHTML = `<section class="card empty"><h2>${q ? 'No notes match' : 'No notes yet'}</h2><p class="hint">${q ? 'Try a different word.' : 'Tap + to write one. Both of you can see and edit every note.'}</p></section>`;
    return;
  }
  box.innerHTML = `${pinned.length ? '<h3 class="cat-h">Pinned</h3>' + pinned.map(cardHTML).join('') : ''}
    ${rest.length ? (pinned.length ? '<h3 class="cat-h">Others</h3>' : '') + rest.map(cardHTML).join('') : ''}`;
  box.querySelectorAll('.note').forEach((c) => {
    const open = (e) => {
      if (e.target.closest('a')) return; // a tapped link opens the website, not the note
      openEditor(store.notes.find((n) => n.id === c.dataset.id));
    };
    c.addEventListener('click', open);
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(e); });
  });
  hydrateImages(box);
}

// ---------- Editor ----------
function openEditor(note) {
  const isNew = !note;
  const id = note ? note.id : newId(); // photos are filed under the note's id, even before it is saved
  let cur = note ? photosOf(note.id).map((p) => ({ rowId: p.id, path: p.storage_path, saved: true })) : [];
  const removedRows = [];
  let busy = 0;
  let dirty = false;
  let color = note ? note.color_profile_id : null;

  const sheet = openSheet(isNew ? 'New note' : 'Note', `
    <input id="n-title" maxlength="120" autocomplete="off" placeholder="Title (optional)" value="${esc(note ? note.title || '' : '')}">
    <textarea id="n-body" class="n-body" placeholder="Write something…">${esc(note ? note.body || '' : '')}</textarea>
    <div id="n-links" class="links-box" hidden></div>
    <p class="label-line">Photos</p>
    <div id="n-photos" class="ph-grid"></div>
    <div class="ph-actions">
      <button type="button" class="chip-btn" id="n-take">📷 Take photo</button>
      <button type="button" class="chip-btn" id="n-pick">🖼️ Choose photos</button>
    </div>
    <input type="file" id="n-cam" accept="image/*" capture="environment" hidden>
    <input type="file" id="n-gal" accept="image/*" multiple hidden>
    <p class="label-line">Color <span class="hint">(optional)</span></p>
    <div class="toggles" id="n-color">
      <button type="button" class="chip-btn colorbtn ${color ? '' : 'on'}" data-id="">None</button>
      ${state.profiles.map((p) => `<button type="button" class="chip-btn colorbtn ${color === p.id ? 'on' : ''}" data-id="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`).join('')}
    </div>
    <label class="inline-box"><input type="checkbox" id="n-pin" ${note && note.pinned ? 'checked' : ''}> 📌 Pin to the top</label>
    ${note ? `<p class="hint n-meta">Created ${esc(stamp(note.created_at))} · Edited ${esc(stamp(note.updated_at))}</p>` : ''}
    <button class="btn" id="n-save">Save</button>
    ${note ? '<button class="btn danger" id="n-del">Delete note</button>' : ''}`);
  const q = (s) => sheet.body.querySelector(s);

  // Any web addresses in the note show up as tappable links.
  const refreshLinks = () => {
    const links = extractLinks(q('#n-title').value + '\n' + q('#n-body').value);
    const box = q('#n-links');
    box.hidden = !links.length;
    box.innerHTML = links.length
      ? '<p class="label-line">Links (tap to open)</p>' + links.map((l) => `<a class="linkpill" href="${esc(l.href)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join('')
      : '';
  };
  ['#n-title', '#n-body'].forEach((s) => q(s).addEventListener('input', () => { dirty = true; refreshLinks(); }));
  q('#n-pin').addEventListener('change', () => { dirty = true; });
  q('#n-color').querySelectorAll('.colorbtn').forEach((b) => b.addEventListener('click', () => {
    color = b.dataset.id || null;
    dirty = true;
    q('#n-color').querySelectorAll('.colorbtn').forEach((x) => x.classList.toggle('on', x === b));
  }));
  refreshLinks();

  // Photos
  const setSaveState = () => { q('#n-save').disabled = busy > 0; };
  const drawPhotos = () => {
    const g = q('#n-photos');
    g.innerHTML = cur.map((p, i) => `<div class="ph"><img data-path="${esc(thumbPath(p.path))}" data-i="${i}" alt="Photo"><button type="button" class="ph-x" data-rm="${i}" aria-label="Remove photo">×</button></div>`).join('')
      + (busy ? '<div class="ph ph-busy">Uploading…</div>' : '');
    hydrateImages(g);
    g.querySelectorAll('img').forEach((im) => im.addEventListener('click', () => openViewer(cur[Number(im.dataset.i)].path)));
    g.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
      const p = cur.splice(Number(b.dataset.rm), 1)[0];
      dirty = true;
      if (p.saved) removedRows.push(p); else removePhotos([p.path]); // an unsaved upload can go right away
      drawPhotos();
    }));
  };
  const addFiles = async (files) => {
    for (const f of files) {
      busy++;
      drawPhotos();
      setSaveState();
      try {
        const path = await uploadPhoto(f, `notes/${id}`);
        cur.push({ path, saved: false });
        dirty = true;
      } catch (e) {
        toast(e.message === 'unsupported' ? "That photo couldn't be read. Try a JPEG or PNG." : "Couldn't upload that photo. Check your connection and try again.", 'bad');
      } finally {
        busy--;
        drawPhotos();
        setSaveState();
      }
    }
  };
  q('#n-take').addEventListener('click', () => q('#n-cam').click());
  q('#n-pick').addEventListener('click', () => q('#n-gal').click());
  ['#n-cam', '#n-gal'].forEach((s) => q(s).addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; addFiles(files); }));
  drawPhotos();

  // Closing with unsaved changes asks first (and cleans up photos that were never saved).
  const discardUploads = () => removePhotos(cur.filter((p) => !p.saved).map((p) => p.path));
  sheet.body.closest('.sheet-overlay').querySelector('.close').addEventListener('click', async (e) => {
    e.stopImmediatePropagation();
    if (dirty) {
      const discard = await choose({ title: 'Discard your changes?', choices: [{ label: 'Discard', value: true, kind: 'danger' }] });
      if (!discard) return;
    }
    discardUploads();
    sheet.close();
  }, true);

  const reload = async () => { try { await loadNotes(); } catch (e) { /* offline */ } rerender(); };

  q('#n-save').addEventListener('click', async () => {
    const title = q('#n-title').value.trim() || null;
    const body = q('#n-body').value;
    if (!title && !body.trim() && !cur.length) return toast('Write something or add a photo first.', 'bad');
    const fields = { title, body, pinned: q('#n-pin').checked, color_profile_id: color };
    const btn = q('#n-save');
    btn.disabled = true;
    try {
      if (isNew) {
        const r = await sb.from('notes').insert({ id, ...fields });
        if (r.error) throw r.error;
      } else {
        let version = note.version;
        for (let attempt = 0; attempt < 2; attempt++) {
          const r = await sb.from('notes').update(fields).eq('id', id).eq('version', version).select();
          if (r.error) throw r.error;
          if (r.data.length) break;
          // Someone else saved this note while it was open. Ask before replacing their version.
          if (attempt === 1) throw conflict();
          const force = await choose({
            title: 'This note was changed',
            message: 'Someone else saved changes while you were editing.',
            choices: [{ label: 'Save mine anyway', value: true }],
          });
          if (!force) { btn.disabled = false; return; }
          const latest = await sb.from('notes').select('version').eq('id', id).single();
          if (latest.error) throw latest.error;
          version = latest.data.version;
        }
      }
      const adds = cur.filter((p) => !p.saved).map((p) => ({ note_id: id, storage_path: p.path }));
      if (adds.length) {
        const r = await sb.from('note_photos').insert(adds);
        if (r.error) throw r.error;
      }
      if (removedRows.length) {
        const r = await sb.from('note_photos').delete().in('id', removedRows.map((p) => p.rowId));
        if (r.error) throw r.error;
        removePhotos(removedRows.map((p) => p.path));
      }
      dirty = false;
      cur = cur.map((p) => ({ ...p, saved: true }));
      sheet.close();
      await reload();
      toast('Saved.');
    } catch (e) {
      toast(e.conflict ? 'Couldn\'t save because the note changed again. Please try once more.' : "Couldn't save. Check your connection and try again.", 'bad');
    } finally { btn.disabled = false; }
  });

  if (note) {
    q('#n-del').addEventListener('click', async () => {
      const ok = await choose({ title: 'Delete this note?', message: 'It will disappear for both of you.', choices: [{ label: 'Delete', value: true, kind: 'danger' }] });
      if (!ok) return;
      try {
        const r = await sb.from('notes').update({ deleted_at: new Date().toISOString() }).eq('id', id).eq('version', note.version).select();
        if (r.error) throw r.error;
        if (!r.data.length) throw conflict();
        dirty = false;
        sheet.close();
        await reload();
        toast('Deleted.');
      } catch (e) {
        toast(e.conflict ? 'This note just changed. Open it again to see the latest.' : "Couldn't delete. Please try again.", 'bad');
      }
    });
  }
}
// A short list of note titles for the Home screen. Nothing is shown when there are no notes.
export function homeCard(el) {
  const notes = [...store.notes].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updated_at.localeCompare(a.updated_at));
  if (!notes.length) { el.innerHTML = ''; return; }
  const name = (n) => (n.title || (n.body || '').trim().split('\n')[0] || 'Photo note').slice(0, 80);
  const shown = notes.slice(0, 8);
  el.innerHTML = `<section class="card">
    <div class="card-head"><h2>Notes</h2><a class="link" href="#/notes">Open notes</a></div>
    ${shown.map((n) => `<a class="home-note" href="#/notes">${n.pinned ? '📌 ' : ''}${esc(name(n))}</a>`).join('')}
    ${notes.length > shown.length ? `<p class="empty-line">+${notes.length - shown.length} more</p>` : ''}
  </section>`;
}
