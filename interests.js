// Events you are interested in: a link, date and time, notes, and a "Going" button
// that puts the ones you decide to go to on the calendar.
import { sb, state } from './db.js';
import { esc, toast } from './ui.js';
import { fmtDay, fmtTime, todayISO, addDays, DOW } from './recur.js';
import { openSheet, choose } from './parts.js';
import { linkify } from './links.js';
import { store, loadEvents, saveEdit, deleteOccurrence } from './events.js';
import { recurOf } from './addcal.js';
import { newId } from './photos.js';

let list = [];
let host = null;
let tab = 'soon'; // 'soon' | 'past'

const rerender = () => { if (host && host.isConnected) renderInterests(host); };
const conflict = () => Object.assign(new Error('conflict'), { conflict: true });

export async function loadInterests() {
  const { data, error } = await sb.from('interest_events').select('*').is('deleted_at', null).order('event_date', { nullsFirst: false });
  if (error) throw error;
  list = data;
}

export function subscribeInterests(onChange) {
  const reload = async () => { try { await loadInterests(); onChange(); } catch (e) { /* offline */ } };
  return sb.channel('interest_events')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'interest_events' }, reload)
    .subscribe();
}

// The notes and the link, as the description of the calendar event.
export const descOf = (x) => [x.notes, x.link].filter(Boolean).join('\n\n') || null;

const sameIds = (a, b) => [...(a || [])].sort().join() === [...(b || [])].sort().join();

// What to change on the calendar event after the interest was edited. Only changed
// things are sent, so a change made on the calendar is never wiped out.
export function buildInterestUpdate(base, cur, ev) {
  // For an event that runs over several days, the calendar event is the one day (and time) you chose
  // when you tapped Going, so the date and time are only carried over for single-day events.
  const single = !cur.end_date && !base.end_date;
  const dateChanged = single && cur.event_date !== base.event_date;
  const startChanged = single && (cur.start_time || null) !== (base.start_time || null);
  const endChanged = single && (cur.end_time || null) !== (base.end_time || null);
  const changed = cur.title !== base.title || descOf(cur) !== descOf(base) || dateChanged || startChanged || endChanged
    || !sameIds(cur.assignee_ids, base.assignee_ids);
  if (!changed) return null;
  return {
    occ: { event: ev, originalDate: ev.start_date },
    fields: {
      title: cur.title !== base.title ? cur.title : ev.title,
      description: descOf(cur) !== descOf(base) ? descOf(cur) : ev.description,
      start_date: dateChanged ? cur.event_date : ev.start_date,
      start_time: startChanged ? cur.start_time : ev.start_time,
      end_time: endChanged ? cur.end_time : ev.end_time,
      assignee_ids: !sameIds(cur.assignee_ids, base.assignee_ids) ? cur.assignee_ids : ev.assignee_ids,
      ...recurOf(ev),
    },
  };
}

const linkedEvent = (x) => (x.calendar_event_id ? store.events.find((e) => e.id === x.calendar_event_id) : null);

// "Going": put the event on the calendar (one calendar event, linked), or take it off again.
async function addToCalendar(x, pick) {
  const id = newId();
  const ins = await sb.from('events').insert({
    id, title: x.title, description: descOf(x), start_date: pick.date, start_time: pick.start, end_time: pick.end, assignee_ids: x.assignee_ids || [],
  });
  if (ins.error) throw ins.error;
  const up = await sb.from('interest_events').update({ calendar_event_id: id }).eq('id', x.id);
  if (up.error) throw up.error;
}

// The days an event runs on (first day to last day, only the chosen weekdays if any were picked).
const daysOn = (x) => (x.weekdays && x.weekdays.length ? [...x.weekdays].sort((a, b) => a - b) : null);
const isRange = (x) => !!(x.end_date && x.end_date > x.event_date);

// Which day to suggest: the first one from today on that the event really runs.
function suggestDate(x) {
  if (!isRange(x)) return x.event_date;
  const days = daysOn(x);
  let d = x.event_date > todayISO() ? x.event_date : todayISO();
  for (let i = 0; i < 400 && d <= x.end_date; i++, d = addDays(d, 1)) {
    if (!days || days.includes(new Date(d + 'T00:00:00').getDay())) return d;
  }
  return x.event_date;
}

// Asks which day and time you are going. Resolves to { date, start, end }.
function pickGoing(x) {
  return new Promise((resolve) => {
    const days = daysOn(x);
    const sheet = openSheet('When are you going?', `
      <p class="hint"><strong>${esc(x.title)}</strong><br>${esc(when(x))}</p>
      <label>Day you're going <input id="g-date" type="date" value="${suggestDate(x)}" ${isRange(x) ? `min="${x.event_date}" max="${x.end_date}"` : ''}></label>
      <label class="inline-box"><input type="checkbox" id="g-all" ${x.start_time ? '' : 'checked'}> All day</label>
      <div class="row" id="g-times" ${x.start_time ? '' : 'hidden'}>
        <label>Starts <input id="g-start" type="time" value="${x.start_time ? x.start_time.slice(0, 5) : ''}"></label>
        <label>Ends (optional) <input id="g-end" type="time" value="${x.end_time ? x.end_time.slice(0, 5) : ''}"></label>
      </div>
      <button class="btn" id="g-add">Add to calendar</button>`);
    const q = (s) => sheet.body.querySelector(s);
    q('#g-all').addEventListener('change', () => { q('#g-times').hidden = q('#g-all').checked; });
    q('#g-add').addEventListener('click', () => {
      const date = q('#g-date').value;
      if (!date) return toast('Pick the day you are going.', 'bad');
      if (isRange(x) && (date < x.event_date || date > x.end_date)) return toast(`That day is outside the dates (${fmtDay(x.event_date)} to ${fmtDay(x.end_date)}).`, 'bad');
      if (isRange(x) && days && !days.includes(new Date(date + 'T00:00:00').getDay())) return toast(`It only runs on ${days.map((d) => DOW[d]).join(', ')}. Pick one of those days.`, 'bad');
      const allDay = q('#g-all').checked;
      const start = allDay ? null : (q('#g-start').value || null);
      const end = allDay ? null : (q('#g-end').value || null);
      if (!allDay && !start) return toast('Add a start time, or choose All day.', 'bad');
      if (start && end && end <= start) return toast('The end time must be after the start time.', 'bad');
      sheet.close();
      resolve({ date, start, end });
    });
  });
}

async function removeFromCalendar(x) {
  const ev = linkedEvent(x);
  if (ev) await deleteOccurrence('series', { event: ev, originalDate: ev.start_date });
  const { error } = await sb.from('interest_events').update({ calendar_event_id: null }).eq('id', x.id);
  if (error) throw error;
}

async function toggleGoing(x) {
  try {
    if (linkedEvent(x)) {
      const ok = await choose({ title: 'Not going after all?', message: 'It will come off the calendar. The event stays saved here.', choices: [{ label: 'Not going', value: 'y', kind: 'danger' }] });
      if (!ok) return;
      await removeFromCalendar(x);
      toast('Taken off the calendar.');
    } else {
      if (!x.event_date) return toast('Add a date first, so it knows where to go on the calendar.', 'bad');
      const pick = await pickGoing(x);
      await addToCalendar(x, pick);
      toast("You're going! It's on the calendar.");
    }
    await Promise.all([loadInterests(), loadEvents()]);
    rerender();
  } catch (e) { toast("Couldn't update. Check your connection and try again.", 'bad'); }
}

function when(x) {
  if (!x.event_date) return 'Date not set';
  let s = fmtDay(x.event_date);
  if (isRange(x)) {
    s += ' – ' + fmtDay(x.end_date);
    const days = daysOn(x);
    s += days ? ' · ' + days.map((d) => DOW[d]).join(', ') : ' · every day';
  }
  if (x.start_time) s += ' · ' + fmtTime(x.start_time) + (x.end_time ? ' – ' + fmtTime(x.end_time) : '');
  return s;
}

function cardHTML(x) {
  const ppl = (x.assignee_ids || []).map((id) => state.profiles.find((p) => p.id === id)).filter(Boolean);
  const color = ppl.length ? ppl[0].color : 'var(--neutral, #8b93a7)';
  const on = !!linkedEvent(x);
  return `<div class="note" data-id="${x.id}" role="button" tabindex="0" style="--c:${esc(color)}">
    <span class="note-bar"></span>
    <div class="note-main">
      <span class="note-title">${esc(x.title)}</span>
      <span class="note-meta">${esc(when(x))}${x.place ? ' · ' + esc(x.place) : ''}</span>
      ${x.link ? `<span class="note-body">${linkify(x.link)}</span>` : ''}
      ${x.notes ? `<span class="note-body">${linkify(x.notes)}</span>` : ''}
      ${ppl.length ? `<span class="note-meta">${ppl.map((p) => esc(p.emoji)).join(' ')}</span>` : ''}
      <button type="button" class="chip-btn ${on ? 'on' : ''}" data-going="${x.id}" aria-pressed="${on}" style="align-self:flex-start;margin-top:6px">${on ? '✓ Going · on the calendar' : 'Going?'}</button>
    </div>
  </div>`;
}

export function renderInterests(el) {
  host = el;
  const today = todayISO();
  const lastDay = (x) => x.end_date || x.event_date;
  const soon = list.filter((x) => !x.event_date || lastDay(x) >= today);
  const past = list.filter((x) => x.event_date && lastDay(x) < today).reverse();
  const shown = tab === 'soon' ? soon : past;
  el.innerHTML = `
    <p class="hint">Events you might want to go to. Tap + to save one, and tap Going? when you decide to go, so it lands on the calendar.</p>
    <div class="seg two" role="radiogroup" aria-label="Events">
      <button class="seg-btn" role="radio" aria-checked="${tab === 'soon'}" data-tab="soon">Coming up (${soon.length})</button>
      <button class="seg-btn" role="radio" aria-checked="${tab === 'past'}" data-tab="past">Past (${past.length})</button>
    </div>
        ${shown.length ? shown.map(cardHTML).join('') : `<section class="card empty"><h2>${tab === 'soon' ? 'No events saved' : 'Nothing in the past'}</h2><p class="hint">${tab === 'soon' ? 'Tap + to save an event you are interested in.' : 'Events whose date has passed show up here.'}</p></section>`}`;
  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; rerender(); }));
  el.querySelectorAll('[data-going]').forEach((b) => b.addEventListener('click', () => toggleGoing(list.find((x) => x.id === b.dataset.going))));
  el.querySelectorAll('.note[data-id]').forEach((c) => {
    const open = (e) => { if (e.target.closest('a, button')) return; openInterestEditor(list.find((x) => x.id === c.dataset.id)); };
    c.addEventListener('click', open);
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(e); });
  });
}

export function openInterestEditor(item) {
  const v = item || { title: '', link: '', event_date: '', end_date: '', weekdays: null, start_time: null, end_time: null, place: '', notes: '', assignee_ids: [] };
  const wds = v.weekdays || [];
  const sheet = openSheet(item ? 'Edit event' : 'New event', `
    <label>Name <input id="i-title" maxlength="120" autocomplete="off" value="${esc(v.title)}"></label>
    <label>Link to the event page <input id="i-link" type="url" inputmode="url" autocomplete="off" placeholder="https://…" value="${esc(v.link || '')}"></label>
    <label>Date <input id="i-date" type="date" value="${v.event_date || ''}"></label>
    <label>Last day (optional) <input id="i-endd" type="date" value="${v.end_date || ''}"></label>
    <div id="i-days-wrap" ${v.end_date ? '' : 'hidden'}>
      <p class="label-line">Only on these days <span class="hint">Optional. Leave them all off and it runs every day between the dates.</span></p>
      <div class="toggles" id="i-days">${DOW.map((d, i) => `<button type="button" class="chip-btn toggle ${wds.includes(i) ? 'on' : ''}" aria-pressed="${wds.includes(i)}" data-wd="${i}">${d}</button>`).join('')}</div>
    </div>
    <div class="row">
      <label>Starts <input id="i-start" type="time" value="${v.start_time ? v.start_time.slice(0, 5) : ''}"></label>
      <label>Ends (optional) <input id="i-end" type="time" value="${v.end_time ? v.end_time.slice(0, 5) : ''}"></label>
    </div>
    <label>Place (optional) <input id="i-place" maxlength="160" autocomplete="off" value="${esc(v.place || '')}"></label>
    <label>Notes (optional) <textarea id="i-notes" rows="4">${esc(v.notes || '')}</textarea></label>
    <p class="label-line">Who would go? <span class="hint">Optional.</span></p>
    <div class="toggles" id="i-who">${state.profiles.map((p) => `<button type="button" class="chip-btn toggle ${(v.assignee_ids || []).includes(p.id) ? 'on' : ''}" aria-pressed="${(v.assignee_ids || []).includes(p.id)}" data-id="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`).join('')}</div>
    ${item ? '<button class="btn" id="i-save">Save</button><button class="btn ghost" id="i-cal"></button><button class="btn danger" id="i-del">Delete</button>'
      : '<button class="btn" id="i-go">Save and mark as going</button><button class="btn ghost" id="i-save">Just save it for now</button>'}`);
  const q = (s) => sheet.body.querySelector(s);
  sheet.body.querySelectorAll('.toggle').forEach((b) => b.addEventListener('click', () => {
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
  }));

  q('#i-endd').addEventListener('input', () => { q('#i-days-wrap').hidden = !q('#i-endd').value; });

  const read = () => {
    const title = q('#i-title').value.trim();
    if (!title) return { error: 'Please enter a name.' };
    const start = q('#i-start').value || null;
    const end = q('#i-end').value || null;
    if (end && !start) return { error: 'Add a start time, or clear the end time.' };
    if (start && end && end <= start) return { error: 'The end time must be after the start time.' };
    const date = q('#i-date').value || null;
    const endDate = q('#i-endd').value || null;
    if (endDate && !date) return { error: 'Add the first date too, or clear the last day.' };
    if (endDate && date && endDate < date) return { error: 'The last day must be on or after the first date.' };
    const picked = endDate ? [...q('#i-days').querySelectorAll('.toggle.on')].map((b) => Number(b.dataset.wd)).sort((a, b) => a - b) : [];
    return { fields: {
      title, link: q('#i-link').value.trim() || null, event_date: date, end_date: endDate, weekdays: picked.length ? picked : null,
      start_time: start, end_time: end, place: q('#i-place').value.trim() || null, notes: q('#i-notes').value.trim() || null,
      assignee_ids: [...q('#i-who').querySelectorAll('.toggle.on')].map((b) => b.dataset.id),
    } };
  };

  const done = async (msg, kind = '') => {
    sheet.close();
    try { await Promise.all([loadInterests(), loadEvents()]); } catch (e) { /* offline */ }
    rerender();
    if (msg) toast(msg, kind);
  };
  const failed = async (e) => {
    if (e.conflict) await done('Someone changed this at the same time. Showing the latest version.', 'bad');
    else toast("Couldn't save. Check your connection and try again.", 'bad');
  };

  // Saves the interest; if it is on the calendar, updates that same event (never a second one).
  async function save(fields) {
    if (!item) {
      const { error } = await sb.from('interest_events').insert(fields);
      if (error) throw error;
      return;
    }
    const { data, error } = await sb.from('interest_events').update(fields).eq('id', item.id).eq('version', item.version).select();
    if (error) throw error;
    if (!data.length) throw conflict();
    const ev = linkedEvent(item);
    if (ev && fields.event_date) {
      const upd = buildInterestUpdate(item, { ...item, ...fields }, ev);
      if (upd) await saveEdit('series', upd.occ, upd.fields);
    }
  }

  if (!item) {
    q('#i-go').addEventListener('click', async () => {
      const r = read();
      if (r.error) return toast(r.error, 'bad');
      if (!r.fields.event_date) return toast('Add a date first, so it knows where to go on the calendar.', 'bad');
      const pick = await pickGoing(r.fields);
      const btn = q('#i-go');
      btn.disabled = true;
      try {
        const { data, error } = await sb.from('interest_events').insert(r.fields).select().single();
        if (error) throw error;
        await addToCalendar(data, pick);
        await done("Saved. You're going! It's on the calendar.");
      } catch (e) { await failed(e); } finally { btn.disabled = false; }
    });
  }

  q('#i-save').addEventListener('click', async () => {
    const r = read();
    if (r.error) return toast(r.error, 'bad');
    const btn = q('#i-save');
    btn.disabled = true;
    try { await save(r.fields); await done('Saved.'); } catch (e) { await failed(e); } finally { btn.disabled = false; }
  });

  if (item) {
    const ev = linkedEvent(item);
    q('#i-cal').textContent = ev ? '✓ Going · tap to remove from calendar' : "I'm going · add to calendar";
    q('#i-cal').addEventListener('click', async () => {
      const r = read();
      if (r.error) return toast(r.error, 'bad');
      const f = r.fields;
      try {
        if (ev) {
          const ok = await choose({ title: 'Not going after all?', message: 'It will come off the calendar. The event stays saved here.', choices: [{ label: 'Not going', value: 'y', kind: 'danger' }] });
          if (!ok) return;
          await removeFromCalendar(item);
          return await done('Taken off the calendar.');
        }
        if (!f.event_date) return toast('Add a date first, so it knows where to go on the calendar.', 'bad');
        const pick = await pickGoing(f);
        await save(f);
        await addToCalendar({ ...item, ...f }, pick);
        await done("You're going! It's on the calendar.");
      } catch (e) { await failed(e); }
    });
    q('#i-del').addEventListener('click', async () => {
      const ok = await choose({ title: 'Delete this event?', choices: [{ label: 'Delete', value: 'y', kind: 'danger' }] });
      if (!ok) return;
      try {
        const { error } = await sb.from('interest_events').update({ deleted_at: new Date().toISOString() }).eq('id', item.id);
        if (error) throw error;
        await done('Deleted. (Anything already on the calendar stays there.)');
      } catch (e) { await failed(e); }
    });
  }
}
