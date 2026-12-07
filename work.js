// Work schedule: a week grid (days across, hours down) plus a quick editor for entries.
// Entries are regular calendar events marked with a work type, so repeating,
// "this event only" changes and deleting all work the same way.
import { state } from './db.js';
import { esc, toast } from './ui.js';
import { fmtTime, fmtDay, DOW, addDays, todayISO } from './recur.js';
import { createEvent, saveEdit, deleteOccurrence, loadEvents } from './events.js';
import { openSheet, choose, peopleFor } from './parts.js';
import { recurrenceHTML, wireRecurrence, readRecurrence } from './recurform.js';

// Styles for the work view.
if (typeof document !== 'undefined') {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = 'work.css';
  document.head.appendChild(css);
}

export const KINDS = {
  appointment: { label: 'Appointment', short: 'Appt' },
  reception: { label: 'Receptioning', short: 'Recep.' },
  blocked: { label: 'Blocked off', short: 'Blocked' },
};

// Each entry is painted in the color of the person it is for (side by side if it is for several).
function lum(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return 0.3;
  const n = parseInt(m[1], 16);
  const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
}
function paint(o) {
  const found = peopleFor(o).map((p) => p.color);
  const cs = found.length ? found : ['#8b93a7'];
  const base = cs.length === 1
    ? `linear-gradient(${cs[0]},${cs[0]})`
    : `linear-gradient(90deg,${cs.map((c, i) => `${c} ${(i * 100) / cs.length}% ${((i + 1) * 100) / cs.length}%`).join(',')})`;
  const stripes = o.event.work_kind === 'blocked' ? 'repeating-linear-gradient(45deg,rgba(255,255,255,.35) 0 5px,transparent 5px 10px),' : '';
  const ink = cs.reduce((a, c) => a + lum(c), 0) / cs.length > 0.4 ? '#111' : '#fff';
  return `background:${stripes}${base};color:${ink}`;
}
const whoIcons = (o) => peopleFor(o).map((p) => `<span class="mini" style="--c:${esc(p.color)}">${esc(p.emoji)}</span>`).join('');

const HOUR_H = 44; // pixels per hour on the grid
const mins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const hhmm = (t) => (t ? t.slice(0, 5) : '');
const pad2 = (n) => String(n).padStart(2, '0');
const fromMins = (n) => { const c = Math.max(0, Math.min(23 * 60 + 59, n)); return `${pad2(Math.floor(c / 60))}:${pad2(c % 60)}`; };
const hourLabel = (h) => `${h % 12 || 12} ${h < 12 || h === 24 ? 'AM' : 'PM'}`;
const shortTime = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${pad2(m)}`; };

// Entries that overlap in time sit side by side instead of on top of each other.
export function layoutDay(list) {
  const items = [...list].sort((a, b) => a.s - b.s || a.e - b.e);
  const out = [];
  let cluster = [];
  let clusterEnd = -1;
  const flush = () => {
    if (!cluster.length) return;
    const lanes = Math.max(...cluster.map((c) => c.lane)) + 1;
    cluster.forEach((c) => out.push({ ...c, lanes }));
    cluster = [];
  };
  for (const it of items) {
    if (it.s >= clusterEnd) { flush(); clusterEnd = -1; }
    const used = new Set(cluster.filter((c) => c.e > it.s).map((c) => c.lane));
    let lane = 0;
    while (used.has(lane)) lane++;
    cluster.push({ ...it, lane });
    clusterEnd = Math.max(clusterEnd, it.e);
  }
  flush();
  return out;
}

// ---------- The grid ----------
export function workBodyHTML(range, entries, selected) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(range.from, i));
  const timed = entries.map((o, i) => ({ o, i })).filter(({ o }) => o.start_time);
  const allDay = entries.map((o, i) => ({ o, i })).filter(({ o }) => !o.start_time);
  const endOf = (o) => (o.end_time ? mins(o.end_time) : mins(o.start_time) + 60);

  let startH = 9;
  let endH = 17;
  for (const { o } of timed) {
    startH = Math.min(startH, Math.floor(mins(o.start_time) / 60));
    endH = Math.max(endH, Math.ceil(endOf(o) / 60));
  }
  endH = Math.min(24, Math.max(endH, startH + 6));
  const height = (endH - startH) * HOUR_H;
  const today = todayISO();

  const head = days.map((d) => {
    const dt = new Date(d + 'T00:00:00');
    return `<button class="wk-head ${d === today ? 'today' : ''} ${d === selected ? 'sel' : ''}" data-date="${d}" aria-label="${esc(fmtDay(d))}"><span>${DOW[dt.getDay()][0]}</span><b>${dt.getDate()}</b></button>`;
  }).join('');

  const chips = days.map((d) => `<div class="wk-ad">${allDay.filter(({ o }) => o.date === d).map(({ o, i }) =>
    `<button class="wk-chip ${o.event.work_kind}" data-i="${i}" style="${paint(o)}">${esc(KINDS[o.event.work_kind].short)}</button>`).join('')}</div>`).join('');

  const hours = Array.from({ length: endH - startH + 1 }, (_, k) =>
    `<span class="wk-hr" style="top:${k * HOUR_H}px">${hourLabel(startH + k)}</span>`).join('');

  const cols = days.map((d) => {
    const laid = layoutDay(timed.filter(({ o }) => o.date === d).map(({ o, i }) => ({ s: mins(o.start_time), e: endOf(o), i })));
    const blocks = laid.map((b) => {
      const o = entries[b.i];
      const top = ((b.s - startH * 60) / 60) * HOUR_H;
      const h = Math.max(14, ((b.e - b.s) / 60) * HOUR_H - 1);
      const kind = o.event.work_kind;
      return `<button class="wk-block ${kind}" data-i="${b.i}" style="top:${top}px;height:${h}px;left:${(b.lane / b.lanes) * 100}%;width:${100 / b.lanes}%;${paint(o)}">
        <span>${esc(KINDS[kind].short)}</span>${h >= 30 ? `<span>${shortTime(o.start_time)}</span>` : ''}</button>`;
    }).join('');
    return `<div class="wk-col ${d === selected ? 'sel' : ''}" data-date="${d}" style="height:${height}px">${blocks}</div>`;
  }).join('');

  const dayEntries = entries.map((o, i) => ({ o, i })).filter(({ o }) => o.date === selected)
    .sort((a, b) => (a.o.start_time || '').localeCompare(b.o.start_time || ''));
  const list = dayEntries.length
    ? dayEntries.map(({ o, i }) => {
      const kind = o.event.work_kind;
      const time = o.start_time ? `${fmtTime(o.start_time)}${o.end_time ? ' – ' + fmtTime(o.end_time) : ''}` : 'All day';
      const note = o.title !== KINDS[kind].label ? ` · ${esc(o.title)}` : '';
      return `<button class="wk-row" data-i="${i}"><span class="wk-dot ${kind}" style="${paint(o)}"></span><span class="ev-main"><span class="ev-title">${esc(KINDS[kind].label)}${note}</span><span class="ev-sub">${esc(time)}</span></span><span class="who">${whoIcons(o)}</span></button>`;
    }).join('')
    : '<p class="empty-line">Nothing on this day.</p>';

  return `<section class="card wk">
      <div class="wk-top"><span></span>${head}</div>
      <div class="wk-top wk-allrow"><span class="wk-lbl">All day</span>${chips}</div>
      <div class="wk-grid" data-start-h="${startH}"><div class="wk-gutter" style="height:${height}px">${hours}</div>${cols}</div>
      <p class="hint wk-tip">Tap an empty spot to add an entry. Tap a block to change it.</p>
    </section>
    <section class="card"><h2 class="day-title">${esc(fmtDay(selected))}</h2>${list}</section>`;
}

export function wireWork(root, entries, { onSelect, onSaved }) {
  root.querySelectorAll('.wk-head').forEach((b) => b.addEventListener('click', () => onSelect(b.dataset.date)));
  root.querySelectorAll('.wk-block, .wk-chip, .wk-row').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    openWorkEditor(entries[Number(b.dataset.i)], null, onSaved);
  }));
  const grid = root.querySelector('.wk-grid');
  root.querySelectorAll('.wk-col').forEach((col) => col.addEventListener('click', (e) => {
    if (e.target.closest('.wk-block')) return;
    const y = e.clientY - col.getBoundingClientRect().top;
    const startMin = Number(grid.dataset.startH) * 60 + Math.floor(y / HOUR_H * 2) * 30;
    openWorkEditor(null, { date: col.dataset.date, start: fromMins(startMin), end: fromMins(startMin + 60) }, onSaved);
  }));
}

// ---------- The editor ----------
const isDefaultTitle = (t) => Object.values(KINDS).some((k) => k.label === t);

export function openWorkEditor(occ, defaults, onSaved) {
  const ev = occ ? occ.event : null;
  const d = occ
    ? { kind: ev.work_kind, title: occ.title, date: occ.date, start: hhmm(occ.start_time), end: hhmm(occ.end_time), allDay: !occ.start_time }
    : { kind: 'appointment', title: '', date: defaults.date, start: defaults.start || '09:00', end: defaults.end || '10:00', allDay: false };
  let kind = d.kind;
  const who = occ ? (ev.assignee_ids || []) : (state.me ? [state.me.id] : []);

  const sheet = openSheet(occ ? 'Edit work entry' : 'Add to work schedule', `
    <p class="label-line">Type</p>
    <div class="toggles" id="w-kind">${Object.entries(KINDS).map(([k, v]) => `<button type="button" class="chip-btn kindbtn ${k === kind ? 'on' : ''}" aria-pressed="${k === kind}" data-k="${k}">${v.label}</button>`).join('')}</div>
    <p class="label-line">Who is it for?</p>
    <div class="toggles" id="w-who">${state.profiles.map((p) => `<button type="button" class="chip-btn toggle ${who.includes(p.id) ? 'on' : ''}" aria-pressed="${who.includes(p.id)}" data-id="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`).join('')}</div>
    <label>Date <input id="w-date" type="date" value="${esc(d.date)}"></label>
    <label id="w-allday-wrap" class="inline-box" hidden><input type="checkbox" id="w-allday" ${d.allDay ? 'checked' : ''}> All day</label>
    <div class="row" id="w-times">
      <label>Starts <input id="w-start" type="time" value="${esc(d.start)}"></label>
      <label>Ends <input id="w-end" type="time" value="${esc(d.end)}"></label>
    </div>
    <label>Note (optional) <input id="w-note" maxlength="80" autocomplete="off" placeholder="Please don't use client names" value="${esc(isDefaultTitle(d.title) ? '' : d.title)}"></label>
    ${recurrenceHTML(ev)}
    <button class="btn" id="w-save">Save</button>
    ${occ ? '' : '<button class="btn ghost" id="w-more">Save and add another</button>'}
    ${occ ? '<button class="btn danger" id="w-del">Delete</button>' : ''}`);
  const q = (s) => sheet.body.querySelector(s);

  const sync = () => {
    q('#w-allday-wrap').hidden = kind !== 'blocked';
    q('#w-times').hidden = kind === 'blocked' && q('#w-allday').checked;
  };
  sheet.body.querySelectorAll('.kindbtn').forEach((b) => b.addEventListener('click', () => {
    kind = b.dataset.k;
    sheet.body.querySelectorAll('.kindbtn').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    sync();
  }));
  q('#w-allday').addEventListener('change', sync);
  sheet.body.querySelectorAll('.toggle').forEach((b) => b.addEventListener('click', () => {
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
  }));
  wireRecurrence(sheet.body);
  sync();

  const collect = () => {
    const date = q('#w-date').value;
    if (!date) return { error: 'Please choose a date.' };
    const people = [...q('#w-who').querySelectorAll('.toggle.on')].map((b) => b.dataset.id);
    if (!people.length) return { error: 'Pick who this work entry is for.' };
    const allDay = kind === 'blocked' && q('#w-allday').checked;
    const start = allDay ? null : q('#w-start').value;
    const end = allDay ? null : q('#w-end').value;
    if (!allDay) {
      if (!start || !end) return { error: 'Please set a start and end time.' };
      if (end <= start) return { error: 'The end time must be after the start time.' };
    }
    const rec = readRecurrence(sheet.body, date);
    if (rec.error) return { error: rec.error };
    return {
      fields: {
        title: q('#w-note').value.trim() || KINDS[kind].label,
        description: ev ? ev.description : null,
        start_date: date, start_time: start, end_time: end,
        assignee_ids: people, // work entries show in the color of the person they are for
        work_kind: kind,
        ...rec.fields,
      },
    };
  };

  const refresh = async () => { try { await loadEvents(); } catch (e) { /* offline */ } onSaved(); };
  const failed = async (e) => {
    if (e.conflict) { sheet.close(); await refresh(); toast('Someone changed this at the same time. Showing the latest version.', 'bad'); }
    else toast("Couldn't save. Check your connection and try again.", 'bad');
  };

  const save = async (another) => {
    const r = collect();
    if (r.error) return toast(r.error, 'bad');
    const btns = sheet.body.querySelectorAll('.btn');
    btns.forEach((b) => { b.disabled = true; });
    try {
      if (!occ) await createEvent(r.fields);
      else {
        let scope = 'series';
        if (ev.recur_freq) {
          scope = await choose({
            title: 'Change repeating entry',
            message: 'Which entries should this change apply to?',
            choices: [{ label: 'This entry only', value: 'this' }, { label: 'This and future entries', value: 'future' }, { label: 'Entire series', value: 'series' }],
          });
          if (!scope) return;
        }
        await saveEdit(scope, occ, r.fields);
      }
      await refresh();
      if (another) {
        // Keep the sheet open for the next one: same day and type, starting where this one ended.
        q('#w-note').value = '';
        const e = q('#w-end').value || q('#w-start').value;
        q('#w-start').value = e;
        q('#w-end').value = fromMins(mins(e) + 60);
        toast('Saved. Add the next one.');
      } else { sheet.close(); toast('Saved.'); }
    } catch (e) { await failed(e); } finally { btns.forEach((b) => { b.disabled = false; }); }
  };

  q('#w-save').addEventListener('click', () => save(false));
  if (!occ) q('#w-more').addEventListener('click', () => save(true));

  if (occ) {
    q('#w-del').addEventListener('click', async () => {
      const scope = ev.recur_freq
        ? await choose({
          title: 'Delete repeating entry',
          choices: [{ label: 'This entry only', value: 'this', kind: 'danger' }, { label: 'This and future entries', value: 'future', kind: 'danger' }, { label: 'Entire series', value: 'series', kind: 'danger' }],
        })
        : await choose({ title: 'Delete this entry?', choices: [{ label: 'Delete', value: 'series', kind: 'danger' }] });
      if (!scope) return;
      try { await deleteOccurrence(scope, occ); sheet.close(); await refresh(); toast('Deleted.'); } catch (e) { await failed(e); }
    });
  }
    }
