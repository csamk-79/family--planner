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
    ${shown.length ? shown.map(cardHTML).join('') : `<section class="card empty"><h2>${tab === 'soon' ? 'No events saved' : 'Nothing in the past'}</h2><p cla
