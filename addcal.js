// Putting a reminder on the calendar, and keeping the two in step.
// A reminder remembers its calendar event (calendar_event_id), so editing the reminder
// updates that same event instead of creating another.
import { sb } from './db.js';
import { esc, toast } from './ui.js';
import { fmtDay } from './recur.js';
import { openSheet, choose } from './parts.js';
import { store, loadEvents, saveEdit, deleteOccurrence } from './events.js';
import { newId } from './photos.js';

const RECUR_KEYS = ['recur_freq', 'recur_interval', 'recur_weekdays', 'recur_end_type', 'recur_until', 'recur_count'];
export const recurOf = (x) => Object.fromEntries(RECUR_KEYS.map((k) => [k, x[k] === undefined ? null : x[k]]));
const sameIds = (a, b) => [...(a || [])].sort().join() === [...(b || [])].sort().join();

// Works out what to change on the calendar event after the reminder was edited.
// Only things the person actually changed are touched, so a time set on the calendar
// (or edits made there) is never wiped out. Returns null when nothing needs updating.
// base = the reminder as it was when last in step with the event; cur = the form now.
export function buildEventUpdate(base, cur, ev) {
  const titleChanged = cur.title !== base.title;
  const detailsChanged = (cur.details || null) !== (base.details || null);
  const dueChanged = cur.due !== base.due;
  const whoChanged = !sameIds(cur.who, base.who);
  const timeChanged = (cur.time || null) !== (base.time || null);
  const recChanged = JSON.stringify(cur.rec) !== JSON.stringify(base.rec);
  if (!(titleChanged || detailsChanged || dueChanged || whoChanged || recChanged || timeChanged)) return null;
  // A new start time keeps the event's end time only if it is still after the start.
  const endFor = (s, e) => (s && e && e.slice(0, 5) > s.slice(0, 5) ? e : null);
  return {
    // originalDate = where the reminder was, start_date = where it is now: the event moves by the same amount.
    occ: { event: ev, originalDate: base.due },
    fields: {
      title: titleChanged ? cur.title : ev.title,
      description: detailsChanged ? (cur.details || null) : ev.description,
      start_date: cur.due,
      start_time: timeChanged ? (cur.time || null) : ev.start_time,
      end_time: timeChanged ? endFor(cur.time, ev.end_time) : ev.end_time,
      assignee_ids: whoChanged ? cur.who : ev.assignee_ids,
      ...(recChanged ? cur.rec : recurOf(ev)),
    },
  };
}

const timeFields = (idPrefix) => `
  <label class="inline-box"><input type="checkbox" id="${idPrefix}-all"> All day</label>
  <div class="row" id="${idPrefix}-times" hidden>
    <label>Starts <input id="${idPrefix}-start" type="time"></label>
    <label>Ends (optional) <input id="${idPrefix}-end" type="time"></label>
  </div>`;

// Reads the All day / start / end boxes. Returns { start, end } or { error }.
function readTimes(root, p) {
  const allDay = root.querySelector(`#${p}-all`).checked;
  const start = allDay ? null : (root.querySelector(`#${p}-start`).value || null);
  const end = allDay ? null : (root.querySelector(`#${p}-end`).value || null);
  if (!allDay && !start) return { error: 'Pick a start time, or choose All day.' };
  if (start && end && end <= start) return { error: 'The end time must be after the start time.' };
  return { start, end };
}

function wireTimes(root, p) {
  const all = root.querySelector(`#${p}-all`);
  all.addEventListener('change', () => { root.querySelector(`#${p}-times`).hidden = all.checked; });
  root.querySelector(`#${p}-times`).hidden = all.checked;
}

// Adds the reminder to the calendar as a new event, or links it to an event that is already there.
// onAdded(eventId) is called once the reminder and the event are connected.
export function openAddToCalendar({ title, details, date, who, repeat, time, onAdded }) {
  const sheet = openSheet('Add to calendar', `
    <p class="hint"><strong>${esc(title)}</strong><br>${esc(fmtDay(date))}${repeat.recur_freq ? ' · repeats the same way' : ''}</p>
    ${timeFields('ac')}
    <button class="btn" id="ac-add">Add to calendar</button>`);
  const q = (s) => sheet.body.querySelector(s);
  q('#ac-all').checked = !time; // a reminder with a time goes on the calendar at that time
  q('#ac-start').value = time ? time.slice(0, 5) : '';
  wireTimes(sheet.body, 'ac');

  q('#ac-add').addEventListener('click', async () => {
    const t = readTimes(sheet.body, 'ac');
    if (t.error) return toast(t.error, 'bad');

    // The same thing may already be on the calendar (added before, or by hand).
    const dupe = store.events.find((e) => !e.work_kind && e.title === title && e.start_date === date);
    if (dupe) {
      const choice = await choose({
        title: 'Already on the calendar?',
        message: 'There is already an event with this name on that day. Link this reminder to it, or add a new event?',
        choices: [{ label: 'Link to the existing event', value: 'link' }, { label: 'Add a new one', value: 'new' }],
      });
      if (!choice) return;
      if (choice === 'link') {
        sheet.close();
        await onAdded(dupe.id);
        toast('Linked. Changes to this reminder will update that event.');
        return;
      }
    }

    const btn = q('#ac-add');
    btn.disabled = true;
    try {
      const id = newId();
      const { error } = await sb.from('events').insert({
        id, title, description: details || null, start_date: date, start_time: t.start, end_time: t.end, assignee_ids: who, ...repeat,
      });
      if (error) throw error;
      try { await loadEvents(); } catch (e) { /* offline: it will appear on the next refresh */ }
      sheet.close();
      await onAdded(id);
      toast(`Added to the calendar on ${fmtDay(date)}.`);
    } catch (e) {
      toast("Couldn't add it. Check your connection and try again.", 'bad');
      btn.disabled = false;
    }
  });
}

// Changes the time of the calendar event a reminder is linked to.
export function openCalendarTime(ev, onDone) {
  const sheet = openSheet('Calendar time', `
    <p class="hint"><strong>${esc(ev.title)}</strong><br>${esc(fmtDay(ev.start_date))}</p>
    ${timeFields('ct')}
    <button class="btn" id="ct-save">Save</button>`);
  const q = (s) => sheet.body.querySelector(s);
  q('#ct-all').checked = !ev.start_time;
  q('#ct-start').value = ev.start_time ? ev.start_time.slice(0, 5) : '';
  q('#ct-end').value = ev.end_time ? ev.end_time.slice(0, 5) : '';
  wireTimes(sheet.body, 'ct');

  q('#ct-save').addEventListener('click', async () => {
    const t = readTimes(sheet.body, 'ct');
    if (t.error) return toast(t.error, 'bad');
    const btn = q('#ct-save');
    btn.disabled = true;
    try {
      await saveEdit('series', { event: ev, originalDate: ev.start_date }, {
        title: ev.title, description: ev.description, start_date: ev.start_date,
        start_time: t.start, end_time: t.end, assignee_ids: ev.assignee_ids, ...recurOf(ev),
      });
      try { await loadEvents(); } catch (e) { /* offline */ }
      sheet.close();
      toast('Calendar time updated.');
      onDone();
    } catch (e) {
      toast(e.conflict ? 'Someone just changed that event. Please try again.' : "Couldn't save. Check your connection and try again.", 'bad');
      btn.disabled = false;
    }
  });
}

// Takes the reminder's event off the calendar.
export async function removeFromCalendar(ev) {
  await deleteOccurrence('series', { event: ev, originalDate: ev.start_date });
  try { await loadEvents(); } catch (e) { /* offline */ }
}
