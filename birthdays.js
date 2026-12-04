// Birthdays: saving them, turning them into calendar entries, and the Birthdays screen.
// Birthdays are NOT copied into the calendar. The calendar and Home work out each
// birthday's date from this list every time, so editing or deleting one updates
// everywhere automatically and duplicates are impossible.
import { sb, state } from './db.js';
import { esc, toast } from './ui.js';
import { pad, parseISO, todayISO, dayDiff, isLeap, MONTH_NAMES } from './recur.js';
import { openSheet, choose } from './parts.js';
import { uploadPhoto, removePhotos, hydrateImages, thumbPath, newId } from './photos.js';

export const bstore = { list: [] };

export async function loadBirthdays() {
  const { data, error } = await sb.from('birthdays').select('*').is('deleted_at', null).order('name');
  if (error) throw error;
  bstore.list = data;
}

export function subscribeBirthdays(onChange) {
  return sb.channel('birthdays')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'birthdays' }, async () => {
      try { await loadBirthdays(); onChange(); } catch (e) { /* offline */ }
    })
    .subscribe();
}

// A Feb 29 birthday is shown on Feb 28 in years that have no Feb 29.
export function birthdayOn(b, year) {
  const day = b.month === 2 && b.day === 29 && !isLeap(year) ? 28 : b.day;
  return `${year}-${pad(b.month)}-${pad(day)}`;
}

// Calendar entries for every birthday that falls between two dates.
export function birthdayOccurrences(from, to) {
  const out = [];
  const y0 = parseISO(from).getFullYear();
  const y1 = parseISO(to).getFullYear();
  for (const b of bstore.list) {
    for (let y = y0; y <= y1; y++) {
      const date = birthdayOn(b, y);
      if (date >= from && date <= to) {
        out.push({
          kind: 'birthday', birthdayId: b.id, birthday: b, date,
          title: `${b.name}'s birthday`, age: b.birth_year ? y - b.birth_year : null,
          start_time: null, end_time: null, assignee_ids: b.assignee_ids || [],
        });
      }
    }
  }
  return out;
}

export function nextBirthday(b, fromISO) {
  const y = parseISO(fromISO).getFullYear();
  let year = y;
  let date = birthdayOn(b, year);
  if (date < fromISO) { year = y + 1; date = birthdayOn(b, year); }
  return { date, age: b.birth_year ? year - b.birth_year : null, days: dayDiff(fromISO, date) };
}

// ---------- Screen ----------
const ui = { tab: 'upcoming' };
let host = null;
const rerender = () => { if (host && host.isConnected) renderBirthdays(host); };
const daysText = (n) => (n === 0 ? 'Today! 🎉' : n === 1 ? 'Tomorrow' : `In ${n} days`);
const whoChips = (b) => {
  const list = (b.assignee_ids || []).map((id) => state.profiles.find((p) => p.id === id)).filter(Boolean);
  return list.length ? `<span class="who">${list.map((p) => `<span class="mini" style="--c:${esc(p.color)}">${esc(p.emoji)}</span>`).join('')}</span>` : '';
};
// A round photo if there is one, otherwise the cake.
const avatar = (b) => (b.photo_path
  ? `<img data-path="${esc(thumbPath(b.photo_path))}" alt="" style="width:40px;height:40px;border-radius:50%;object-fit:cover;flex:none;background:var(--surface-2)">`
  : '<span class="cake">🎂</span>');
const dateText = (b) => `${MONTH_NAMES[b.month - 1].slice(0, 3)} ${b.day}`;

export function renderBirthdays(el) {
  host = el;
  const today = todayISO();
  const rows = bstore.list.map((b) => ({ b, next: nextBirthday(b, today) })).sort((x, y) => x.next.days - y.next.days);

  let body;
  if (!bstore.list.length) {
    body = `<section class="card empty"><h2>No birthdays yet</h2><p class="hint">Tap + to add one. It will appear on the calendar every year by itself.</p></section>`;
  } else if (ui.tab === 'upcoming') {
    body = `<section class="card">${rows.map(({ b, next }) => `
      <button class="brow" data-id="${b.id}">
        ${avatar(b)}
        <span class="ev-main"><span class="ev-title">${esc(b.name)}</span>
        <span class="ev-sub">${dateText(b)}${next.age ? ` · turns ${next.age}` : ''}</span></span>
        ${whoChips(b)}
        <span class="when ${next.days <= 7 ? 'soon' : ''}">${daysText(next.days)}</span>
      </button>`).join('')}</section>`;
  } else {
    const thisMonth = new Date().getMonth() + 1;
    body = MONTH_NAMES.map((name, i) => {
      const list = bstore.list.filter((b) => b.month === i + 1).sort((x, y) => x.day - y.day);
      return `<section class="card mgroup ${i + 1 === thisMonth ? 'now' : ''}"><h2>${name}</h2>
        ${list.length ? list.map((b) => `<button class="brow" data-id="${b.id}">
          <span class="dayn">${b.day}</span>
          <span class="ev-main"><span class="ev-title">${esc(b.name)}</span>
          ${b.birth_year ? `<span class="ev-sub">Born ${b.birth_year}</span>` : ''}</span>${whoChips(b)}</button>`).join('') : '<p class="empty-line">No birthdays</p>'}
      </section>`;
    }).join('');
  }

  el.innerHTML = `
    <div class="seg two"><button class="seg-btn" role="radio" aria-checked="${ui.tab === 'upcoming'}" data-tab="upcoming">Upcoming</button>
    <button class="seg-btn" role="radio" aria-checked="${ui.tab === 'month'}" data-tab="month">By month</button></div>
    ${body}
    <button class="fab" id="add-b" aria-label="Add birthday">+</button>`;

  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { ui.tab = b.dataset.tab; rerender(); }));
  el.querySelectorAll('.brow').forEach((r) => r.addEventListener('click', () => openEditor(bstore.list.find((b) => b.id === r.dataset.id))));
  el.querySelector('#add-b').addEventListener('click', () => openEditor(null));
  hydrateImages(el);
}

const MAX_DAY = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function openEditor(b) {
  const id = b ? b.id : newId(); // the photo is filed under the birthday's id, even before it is saved
  const oldPhoto = b ? b.photo_path : null;
  let photo = oldPhoto;
  let newUpload = null;
  let busy = false;
  let saved = false;
  const sheet = openSheet(b ? 'Edit birthday' : 'Add birthday', `
    <label>Name <input id="b-name" maxlength="60" autocomplete="off" value="${esc(b ? b.name : '')}"></label>
    <div class="row">
      <label>Month <select id="b-month">${MONTH_NAMES.map((m, i) => `<option value="${i + 1}" ${b && b.month === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
      <label>Day <input id="b-day" type="number" inputmode="numeric" min="1" max="31" value="${b ? b.day : ''}"></label>
    </div>
    <p class="label-line">Photo (optional)</p>
    <div id="b-pic" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:6px 0 4px"></div>
    <input type="file" id="b-cam" accept="image/*" capture="environment" hidden>
    <input type="file" id="b-gal" accept="image/*" hidden>
    <label>Birth year (optional) <input id="b-year" type="number" inputmode="numeric" min="1900" max="2100" value="${b && b.birth_year ? b.birth_year : ''}"></label>
    <p class="label-line">Who is it for? <span class="hint">Pick anyone, or nobody. This only sets the color.</span></p>
    <div class="toggles" id="b-who">${state.profiles.map((p) => { const on = b && (b.assignee_ids || []).includes(p.id); return `<button type="button" class="chip-btn toggle ${on ? 'on' : ''}" aria-pressed="${!!on}" data-id="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`; }).join('')}</div>
    <label>Notes (optional) <textarea id="b-notes" rows="3">${esc(b ? b.notes || '' : '')}</textarea></label>
    <p class="hint">This birthday shows on the calendar and Home every year automatically. A photo is optional.</p>
    <button class="btn" id="b-save">Save</button>
    ${b ? '<button class="btn danger" id="b-del">Delete birthday</button>' : ''}`);
  const q = (s) => sheet.body.querySelector(s);

  const drawPic = () => {
    const box = q('#b-pic');
    box.innerHTML = `${photo
      ? `<img data-path="${esc(thumbPath(photo))}" alt="Photo" style="width:84px;height:84px;border-radius:50%;object-fit:cover;background:var(--surface-2)">`
      : '<span style="width:84px;height:84px;border-radius:50%;display:grid;place-items:center;font-size:2rem;background:var(--surface-2)">🎂</span>'}
      <div class="ph-actions" style="margin:0">
        <button type="button" class="chip-btn" id="b-take">📷 Take photo</button>
        <button type="button" class="chip-btn" id="b-pick">🖼️ Choose photo</button>
        ${photo ? '<button type="button" class="chip-btn bad" id="b-rm" style="margin-left:0">Remove</button>' : ''}
      </div>${busy ? '<span class="hint">Uploading…</span>' : ''}`;
    hydrateImages(box);
    box.querySelector('#b-take').addEventListener('click', () => q('#b-cam').click());
    box.querySelector('#b-pick').addEventListener('click', () => q('#b-gal').click());
    const rm = box.querySelector('#b-rm');
    if (rm) rm.addEventListener('click', () => {
      if (photo === newUpload) { removePhotos([newUpload]); newUpload = null; }
      photo = null;
      drawPic();
    });
  };
  const addPhoto = async (file) => {
    if (!file) return;
    busy = true;
    q('#b-save').disabled = true;
    drawPic();
    try {
      const path = await uploadPhoto(file, `birthdays/${id}`);
      if (newUpload) removePhotos([newUpload]); // replace an earlier unsaved upload
      newUpload = path;
      photo = path;
    } catch (e) {
      toast(e.message === 'unsupported' ? "That photo couldn't be read. Try a JPEG or PNG." : "Couldn't upload that photo. Check your connection and try again.", 'bad');
    } finally {
      busy = false;
      q('#b-save').disabled = false;
      drawPic();
    }
  };
  ['#b-cam', '#b-gal'].forEach((s) => q(s).addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; addPhoto(f); }));
  drawPic();
  // Closing without saving throws away a photo that was just uploaded.
  sheet.body.closest('.sheet-overlay').querySelector('.close').addEventListener('click', () => { if (newUpload && !saved) removePhotos([newUpload]); }, true);

  sheet.body.querySelectorAll('.toggle').forEach((t) => t.addEventListener('click', () => {
    const on = t.getAttribute('aria-pressed') !== 'true';
    t.setAttribute('aria-pressed', String(on));
    t.classList.toggle('on', on);
  }));

  q('#b-save').addEventListener('click', async () => {
    const name = q('#b-name').value.trim();
    const month = Number(q('#b-month').value);
    const day = Number(q('#b-day').value);
    const yearText = q('#b-year').value.trim();
    const year = yearText ? Number(yearText) : null;
    if (!name) return toast('Please enter a name.', 'bad');
    if (!Number.isInteger(day) || day < 1 || day > MAX_DAY[month - 1]) return toast(`Please enter a valid day for ${MONTH_NAMES[month - 1]}.`, 'bad');
    if (year !== null && (!Number.isInteger(year) || year < 1900 || year > new Date().getFullYear())) return toast('Please enter a valid birth year, or leave it empty.', 'bad');
    const fields = { name, month, day, birth_year: year, photo_path: photo, notes: q('#b-notes').value.trim() || null, assignee_ids: [...q('#b-who').querySelectorAll('.toggle.on')].map((t) => t.dataset.id) };
    const btn = q('#b-save');
    btn.disabled = true;
    try {
      if (b) {
        const { data, error } = await sb.from('birthdays').update(fields).eq('id', b.id).eq('version', b.version).select();
        if (error) throw error;
        if (!data.length) { const e = new Error('conflict'); e.conflict = true; throw e; }
      } else {
        const { error } = await sb.from('birthdays').insert({ id, ...fields });
        if (error) throw error;
      }
      saved = true;
      if (oldPhoto && oldPhoto !== photo) removePhotos([oldPhoto]); // the replaced photo is no longer needed
      sheet.close();
      await loadBirthdays();
      rerender();
      toast('Saved. It will show on the calendar automatically.');
    } catch (e) {
      if (e.conflict) {
        toast('Someone changed this at the same time. Showing the latest version.', 'bad');
        sheet.close();
        try { await loadBirthdays(); } catch (_) { /* ignore */ }
        rerender();
      } else toast("Couldn't save. Check your connection and try again.", 'bad');
    } finally { btn.disabled = false; }
  });

  if (b) {
    q('#b-del').addEventListener('click', async () => {
      const ok = await choose({ title: `Delete ${b.name}'s birthday?`, message: 'It will also disappear from the calendar.', choices: [{ label: 'Delete', value: true, kind: 'danger' }] });
      if (!ok) return;
      try {
        const { data, error } = await sb.from('birthdays').update({ deleted_at: new Date().toISOString() }).eq('id', b.id).eq('version', b.version).select();
        if (error) throw error;
        if (!data.length) throw new Error('conflict');
        sheet.close();
        await loadBirthdays();
        rerender();
        toast('Deleted.');
      } catch (e) {
        toast("Couldn't delete. Please try again.", 'bad');
        try { await loadBirthdays(); } catch (_) { /* ignore */ }
      }
    });
  }
}
