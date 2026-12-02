// Dates + the recurring-event engine. Pure functions: no database, no screen.
// Dates are plain "YYYY-MM-DD" text, so time zones can never shift a day.

export const pad = (n) => String(n).padStart(2, '0');
export const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const todayISO = () => toISO(new Date());
export const addDays = (iso, n) => { const d = parseISO(iso); d.setDate(d.getDate() + n); return toISO(d); };
export const dayDiff = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 86400000);
export const daysInMonth = (y, m0) => new Date(y, m0 + 1, 0).getDate();
export const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const startOfWeek = (iso) => addDays(iso, -parseISO(iso).getDay()); // weeks start on Sunday

export function addMonths(iso, n) {
  const d = parseISO(iso);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(day, daysInMonth(d.getFullYear(), d.getMonth())));
  return toISO(d);
}

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${pad(m)} ${h >= 12 ? 'PM' : 'AM'}`;
}
export function fmtDay(iso) {
  const d = parseISO(iso);
  return `${DOW[d.getDay()]}, ${MONTH_NAMES[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
}

// ---------- Recurrence ----------
// An event repeats using: recur_freq (day/week/month/year), recur_interval (every N),
// recur_weekdays (0=Sun..6=Sat, for weekly), and an end: never / date / count.

function* rawDates(ev, start, n) {
  const s = parseISO(start);
  if (ev.recur_freq === 'day') {
    for (let k = 0; ; k++) yield addDays(start, k * n);
  } else if (ev.recur_freq === 'week') {
    const wds = (ev.recur_weekdays && ev.recur_weekdays.length ? [...ev.recur_weekdays] : [s.getDay()]).sort((a, b) => a - b);
    const base = startOfWeek(start);
    for (let k = 0; ; k++) {
      for (const wd of wds) {
        const d = addDays(base, k * n * 7 + wd);
        if (d >= start) yield d;
      }
    }
  } else if (ev.recur_freq === 'month') {
    for (let k = 0; ; k++) {
      const m = s.getMonth() + k * n;
      const y = s.getFullYear() + Math.floor(m / 12);
      const m0 = ((m % 12) + 12) % 12;
      yield toISO(new Date(y, m0, Math.min(s.getDate(), daysInMonth(y, m0))));
    }
  } else if (ev.recur_freq === 'year') {
    for (let k = 0; ; k++) {
      const y = s.getFullYear() + k * n;
      const m0 = s.getMonth();
      yield toISO(new Date(y, m0, Math.min(s.getDate(), daysInMonth(y, m0))));
    }
  }
}

// Every date this event happens on, in order (stops at its end rule).
export function* occurrenceDates(ev) {
  if (!ev.recur_freq) { yield ev.start_date; return; }
  const n = Math.max(1, ev.recur_interval || 1);
  const until = ev.recur_end_type === 'date' ? ev.recur_until : null;
  const max = ev.recur_end_type === 'count' ? Math.max(1, ev.recur_count || 1) : Infinity;
  let produced = 0;
  for (const d of rawDates(ev, ev.start_date, n)) {
    if (until && d > until) return;
    yield d;
    if (++produced >= max) return;
  }
}

export function countBefore(ev, iso) {
  let n = 0;
  for (const d of occurrenceDates(ev)) {
    if (d >= iso || n > 50000) break;
    n++;
  }
  return n;
}

function applyException(ev, originalDate, ex) {
  const o = (ex && ex.overrides) || {};
  const pick = (k) => (k in o ? o[k] : ev[k]);
  return {
    kind: 'event',
    eventId: ev.id,
    event: ev,
    originalDate,
    date: o.start_date || originalDate,
    title: pick('title'),
    description: pick('description'),
    start_time: pick('start_time'),
    end_time: pick('end_time'),
    assignee_ids: pick('assignee_ids') || [],
    recurring: !!ev.recur_freq,
    changed: !!(ex && Object.keys(o).length),
  };
}

// The occurrences of one event that land between from and to (inclusive).
// exceptions = saved changes to single occurrences ("this event only").
export function expand(ev, exceptions, from, to) {
  const byDate = new Map(exceptions.map((x) => [x.original_date, x]));
  const out = [];
  let guard = 0;
  for (const d of occurrenceDates(ev)) {
    if (d > to || ++guard > 30000) break;
    if (d < from) continue;
    const ex = byDate.get(d);
    if (ex && ex.is_cancelled) continue;
    const occ = applyException(ev, d, ex);
    if (occ.date >= from && occ.date <= to) out.push(occ); // skip if it was moved out of view
  }
  // Occurrences moved into view from a date outside it.
  for (const ex of exceptions) {
    const nd = ex.overrides && ex.overrides.start_date;
    if (ex.is_cancelled || !nd) continue;
    if (ex.original_date >= from && ex.original_date <= to) continue;
    if (nd >= from && nd <= to) out.push(applyException(ev, ex.original_date, ex));
  }
  return out;
}

export function describeRecurrence(ev) {
  if (!ev.recur_freq) return '';
  const n = ev.recur_interval || 1;
  const unit = { day: 'day', week: 'week', month: 'month', year: 'year' }[ev.recur_freq];
  let s = n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
  if (ev.recur_freq === 'week' && ev.recur_weekdays && ev.recur_weekdays.length) {
    s += ' on ' + [...ev.recur_weekdays].sort((a, b) => a - b).map((d) => DOW[d]).join(', ');
  }
  if (ev.recur_end_type === 'date' && ev.recur_until) s += `, until ${fmtDay(ev.recur_until)}`;
  if (ev.recur_end_type === 'count' && ev.recur_count) s += `, ${ev.recur_count} times`;
  return s;
}
