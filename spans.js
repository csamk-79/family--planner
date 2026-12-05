// Long daily repeats (a trip, a school break) draw as ONE colored line across the
// month grid instead of a dot on every day. Pure logic, so it is easy to test.
import { addDays } from './recur.js';

// "Every day until an end" events qualify. Never-ending daily events keep their dots.
const isSpanEvent = (ev) => ev && ev.recur_freq === 'day' && (ev.recur_interval || 1) === 1
  && !(ev.recur_weekdays && ev.recur_weekdays.length) && ev.recur_end_type !== 'never';

// items: the calendar items in view. rangeFrom: first day of the grid. weeks: rows in the grid.
// colorsOf(item): the family colors for an item.
// Returns: byDate (date -> stripes to draw in that day's cell), hidden (items covered by a line,
// so they get no dot), rowLanes (how many stacked lines each week row needs).
export function buildSpans(items, rangeFrom, weeks, colorsOf) {
  const byEvent = new Map();
  for (const it of items) {
    if (it.kind !== 'event' || !isSpanEvent(it.event)) continue;
    if (!byEvent.has(it.event.id)) byEvent.set(it.event.id, []);
    byEvent.get(it.event.id).push(it);
  }

  // Consecutive days of the same event make a run. A cancelled day breaks the line in two.
  const runs = [];
  const addRun = (run) => {
    if (run.length >= 2) runs.push({ items: run, start: run[0].date, end: run[run.length - 1].date, colors: colorsOf(run[0]) });
  };
  for (const list of byEvent.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    let run = [list[0]];
    for (let i = 1; i < list.length; i++) {
      if (list[i].date === addDays(run[run.length - 1].date, 1)) run.push(list[i]);
      else { addRun(run); run = [list[i]]; }
    }
    addRun(run);
  }

  const hidden = new Set();
  runs.forEach((r) => r.items.forEach((i) => hidden.add(i)));

  const byDate = new Map();
  const rowLanes = [];
  for (let w = 0; w < weeks; w++) {
    const rs = addDays(rangeFrom, 7 * w);
    const re = addDays(rs, 6);
    const segs = runs
      .filter((r) => r.end >= rs && r.start <= re)
      .map((r) => ({ r, s: r.start > rs ? r.start : rs, e: r.end < re ? r.end : re }))
      .sort((a, b) => a.s.localeCompare(b.s) || b.e.localeCompare(a.e));
    const laneEnd = [];
    for (const g of segs) {
      let lane = laneEnd.findIndex((end) => end < g.s);
      if (lane < 0) { lane = laneEnd.length; laneEnd.push(g.e); } else laneEnd[lane] = g.e;
      for (let d = g.s; d <= g.e; d = addDays(d, 1)) {
        if (!byDate.has(d)) byDate.set(d, []);
        // Rounded ends only where the repeat really starts or stops.
        byDate.get(d).push({ lane, colors: g.r.colors, capL: d === g.r.start, capR: d === g.r.end });
      }
    }
    rowLanes.push(laneEnd.length);
  }
  return { byDate, hidden, rowLanes };
}
