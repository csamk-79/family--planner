// Events: loading, saving, and the "this event / this and future / entire series" rules.
import { sb, state } from './db.js';
import { addDays, dayDiff, parseISO, countBefore, expand } from './recur.js';
import { birthdayOccurrences } from './birthdays.js';
import { holidayOccurrences } from './holidays.js';

export const store = { events: [], exceptions: [] };

export async function loadEvents() {
  const [e, x] = await Promise.all([
    sb.from('events').select('*').is('deleted_at', null),
    sb.from('event_exceptions').select('*'),
  ]);
  if (e.error) throw e.error;
  if (x.error) throw x.error;
  store.events = e.data;
  store.exceptions = x.data;
}

export function subscribeEvents(onChange) {
  const reload = async () => { try { await loadEvents(); onChange(); } catch (err) { /* offline */ } };
  return sb.channel('events')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, reload)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'event_exceptions' }, reload)
    .subscribe();
}

// Which items to show: respects "show/hide family members" and the person filter.
// Events and birthdays follow the same rule: with a person selected, only items
// assigned to that person show; unassigned items show under "Everyone".
export function passesFilters(item, member = 'all') {
  const who = item.assignee_ids || [];
  const hidden = (state.settings && state.settings.hidden_member_ids) || [];
  if (who.length && who.every((id) => hidden.includes(id))) return false;
  if (member !== 'all' && !who.includes(member)) return false;
  return true;
}

// A repeating event can have its own times on each weekday (soccer: Mon 6-7pm, Sat 9-10am).
// weekday_times looks like { "1": { start: "18:00", end: "19:00" }, "6": { start: "09:00", end: "10:00" } }.
export function dayTimes(ev, dateISO) {
  const t = ev.weekday_times && ev.weekday_times[String(parseISO(dateISO).getDay())];
  return t ? { start_time: t.start || null, end_time: t.end || null } : null;
}

// Every event occurrence between two dates, with repeats worked out.
function expandAll(from, to) {
  const byEvent = new Map();
  for (const x of store.exceptions) {
    if (!byEvent.has(x.event_id)) byEvent.set(x.event_id, []);
    byEvent.get(x.event_id).push(x);
  }
  const out = [];
  for (const ev of store.events) {
    const exs = byEvent.get(ev.id) || [];
    const occs = expand(ev, exs, from, to);
    if (ev.weekday_times) {
      // Use each weekday's own time, unless that single day was changed by hand.
      const changed = new Map(exs.map((x) => [x.original_date, x.overrides || {}]));
      for (const o of occs) {
        const t = dayTimes(ev, o.originalDate);
        const ov = changed.get(o.originalDate) || {};
        if (t && !('start_time' in ov)) o.start_time = t.start_time;
        if (t && !('end_time' in ov)) o.end_time = t.end_time;
      }
    }
    out.push(...occs);
  }
  return out;
}

const byTime = (a, b) => a.date.localeCompare(b.date) || (a.start_time || '').localeCompare(b.start_time || '') || a.title.localeCompare(b.title);

// Work schedule entries (appointments, receptioning, blocked time) for the Work view.
export function workEntriesBetween(from, to) {
  return expandAll(from, to).filter((o) => o.event.work_kind && passesFilters(o, 'all')).sort(byTime);
}

// Regular views show ONE line per work day ("Work 9:30 AM - 3:15 PM") instead of every appointment.
function workSummaries(entries) {
  const days = new Map();
  for (const o of entries) {
    const g = days.get(o.date) || { starts: [], ends: [], who: new Set(), count: 0 };
    if (o.start_time) { g.starts.push(o.start_time); g.ends.push(o.end_time || o.start_time); }
    (o.assignee_ids || []).forEach((id) => g.who.add(id));
    g.count++;
    days.set(o.date, g);
  }
  return [...days].map(([date, g]) => ({
    kind: 'work', date, title: 'Work', count: g.count,
    start_time: g.starts.length ? g.starts.sort()[0] : null,
    end_time: g.ends.length ? g.ends.sort().slice(-1)[0] : null,
    assignee_ids: [...g.who],
  }));
}

// Everything happening between two dates: events (repeats worked out), work days, birthdays and holidays.
export function itemsBetween(from, to, member = 'all') {
  const all = expandAll(from, to);
  const items = all.filter((o) => !o.event.work_kind);
  items.push(...workSummaries(all.filter((o) => o.event.work_kind)));
  items.push(...birthdayOccurrences(from, to));
  // US holidays, unless this person turned them off in Settings.
  if (!state.settings || state.settings.show_holidays !== false) items.push(...holidayOccurrences(from, to));
  return items.filter((i) => passesFilters(i, member)).sort(byTime);
}

// ---------- Saving ----------
const FIELDS = ['title', 'description', 'start_date', 'start_time', 'end_time', 'assignee_ids', 'work_kind', 'weekday_times',
  'recur_freq', 'recur_interval', 'recur_weekdays', 'recur_end_type', 'recur_until', 'recur_count'];
const pick = (o) => Object.fromEntries(FIELDS.filter((k) => k in o).map((k) => [k, o[k]]));
const conflict = () => Object.assign(new Error('conflict'), { conflict: true });
const hhmm = (t) => (t ? t.slice(0, 5) : null);
const same = (a, b) => [...(a || [])].sort().join() === [...(b || [])].sort().join();

export async function createEvent(fields) {
  const { error } = await sb.from('events').insert(pick(fields));
  if (error) throw error;
}

// Updates only if nobody else changed the event since we loaded it.
async function updateEvent(ev, patch) {
  const { data, error } = await sb.from('events').update(patch).eq('id', ev.id).eq('version', ev.version).select();
  if (error) throw error;
  if (!data.length) throw conflict();
}

async function saveException(ev, originalDate, patch) {
  const ex = store.exceptions.find((x) => x.event_id === ev.id && x.original_date === originalDate);
  if (ex) {
    const { data, error } = await sb.from('event_exceptions').update(patch).eq('id', ex.id).eq('version', ex.version).select();
    if (error) throw error;
    if (!data.length) throw conflict();
  } else {
    const { error } = await sb.from('event_exceptions').insert({ event_id: ev.id, original_date: originalDate, ...patch });
    if (error) { if (error.code === '23505') throw conflict(); throw error; }
  }
}

// scope: 'this' | 'future' | 'series'.  occ = the occurrence being edited.  f = the form values.
export async function saveEdit(scope, occ, f) {
  const ev = occ.event;

  if (!ev.recur_freq || scope === 'series' || (scope === 'future' && occ.originalDate === ev.start_date)) {
    // Whole event. If the date was changed, shift the series start by the same amount.
    const delta = dayDiff(occ.originalDate, f.start_date);
    await updateEvent(ev, { ...pick(f), start_date: addDays(ev.start_date, delta) });
    return;
  }

  if (scope === 'this') {
    // Save only what differs from the series, so the rest keeps following it.
    const o = {};
    const seriesTimes = dayTimes(ev, occ.originalDate) || { start_time: ev.start_time, end_time: ev.end_time };
    if (f.title !== ev.title) o.title = f.title;
    if ((f.description || null) !== (ev.description || null)) o.description = f.description;
    if (f.start_date !== occ.originalDate) o.start_date = f.start_date;
    if (hhmm(f.start_time) !== hhmm(seriesTimes.start_time)) o.start_time = f.start_time;
    if (hhmm(f.end_time) !== hhmm(seriesTimes.end_time)) o.end_time = f.end_time;
    if (!same(f.assignee_ids, ev.assignee_ids)) o.assignee_ids = f.assignee_ids;
    const existing = store.exceptions.find((x) => x.event_id === ev.id && x.original_date === occ.originalDate);
    if (!existing && !Object.keys(o).length) return;
    await saveException(ev, occ.originalDate, { overrides: o, is_cancelled: false });
    return;
  }

  // 'future': end the old series the day before, and start a new one from this date.
  // The new series is created first, so a failure can never lose events.
  const before = countBefore(ev, occ.originalDate);
  const nf = { ...f };
  if (ev.recur_end_type === 'count' && f.recur_end_type === 'count' && f.recur_count === ev.recur_count) {
    nf.recur_count = Math.max(1, ev.recur_count - before);
  }
  const ins = await sb.from('events').insert(pick(nf)).select().single();
  if (ins.error) throw ins.error;
  await updateEvent(ev, { recur_end_type: 'date', recur_until: addDays(occ.originalDate, -1), recur_count: null });

  // Single-day changes made earlier: carry them over if the dates still line up, otherwise drop them.
  const later = store.exceptions.filter((x) => x.event_id === ev.id && x.original_date >= occ.originalDate);
  const keep = f.start_date === occ.originalDate ? later.filter((x) => x.original_date > occ.originalDate) : [];
  const drop = later.filter((x) => !keep.includes(x));
  if (keep.length) {
    const r = await sb.from('event_exceptions').update({ event_id: ins.data.id }).in('id', keep.map((x) => x.id));
    if (r.error) throw r.error;
  }
  if (drop.length) {
    const r = await sb.from('event_exceptions').delete().in('id', drop.map((x) => x.id));
    if (r.error) throw r.error;
  }
}

export async function deleteOccurrence(scope, occ) {
  const ev = occ.event;
  if (!ev.recur_freq || scope === 'series' || (scope === 'future' && occ.originalDate === ev.start_date)) {
    await updateEvent(ev, { deleted_at: new Date().toISOString() }); // recoverable, not erased
    return;
  }
  if (scope === 'this') {
    await saveException(ev, occ.originalDate, { is_cancelled: true, overrides: {} });
    return;
  }
  await updateEvent(ev, { recur_end_type: 'date', recur_until: addDays(occ.originalDate, -1), recur_count: null });
  const r = await sb.from('event_exceptions').delete().eq('event_id', ev.id).gte('original_date', occ.originalDate);
  if (r.error) throw r.error;
}
