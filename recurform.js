// The "Repeat" part of a form, shared by Reminders and To-do (the Calendar has its own copy).
// Also works out when a repeating item is due next after it is completed.
import { esc } from './ui.js';
import { DOW, occurrenceDates } from './recur.js';

export function presetFor(item) {
  if (!item || !item.recur_freq) return 'none';
  const n = item.recur_interval || 1;
  if (item.recur_weekdays && item.recur_weekdays.length) return 'custom';
  if (item.recur_freq === 'day' && n === 1) return 'day';
  if (item.recur_freq === 'week' && n === 1) return 'week';
  if (item.recur_freq === 'week' && n === 2) return 'biweek';
  if (item.recur_freq === 'month' && n === 1) return 'month';
  if (item.recur_freq === 'year' && n === 1) return 'year';
  return 'custom';
}

export function recurrenceHTML(item) {
  const preset = presetFor(item);
  const unit = item && item.recur_freq ? item.recur_freq : 'week';
  const wds = (item && item.recur_weekdays) || [];
  const endType = item ? item.recur_end_type : 'never';
  const opts = (list, cur) => list.map(([k, t]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${t}</option>`).join('');
  return `
    <label>Repeat <select id="r-rec">${opts([['none', 'Does not repeat'], ['day', 'Every day'], ['week', 'Every week'], ['biweek', 'Every 2 weeks'], ['month', 'Every month'], ['year', 'Every year'], ['custom', 'Custom…']], preset)}</select></label>
    <div id="r-custom" hidden>
      <div class="row"><label>Every <input id="r-n" type="number" inputmode="numeric" min="1" max="99" value="${item && item.recur_interval ? item.recur_interval : 1}"></label>
        <label>Unit <select id="r-unit">${opts([['day', 'days'], ['week', 'weeks'], ['month', 'months'], ['year', 'years']], unit)}</select></label></div>
      <div id="r-wds" class="toggles" hidden>${DOW.map((d, i) => `<button type="button" class="chip-btn toggle ${wds.includes(i) ? 'on' : ''}" aria-pressed="${wds.includes(i)}" data-wd="${i}">${d}</button>`).join('')}</div>
    </div>
    <div id="r-ends" hidden>
      <label>Ends <select id="r-end-type">${opts([['never', 'Never'], ['date', 'On a date'], ['count', 'After a number of times']], endType)}</select></label>
      <label id="r-until-wrap" hidden>End date <input id="r-until" type="date" value="${item && item.recur_until ? esc(item.recur_until) : ''}"></label>
      <label id="r-count-wrap" hidden>Number of times <input id="r-count" type="number" inputmode="numeric" min="1" max="999" value="${item && item.recur_count ? item.recur_count : 10}"></label>
    </div>`;
}

// Shows/hides the right boxes as the choices change.
export function wireRecurrence(root) {
  const q = (s) => root.querySelector(s);
  const sync = () => {
    const p = q('#r-rec').value;
    q('#r-custom').hidden = p !== 'custom';
    q('#r-wds').hidden = !(p === 'custom' && q('#r-unit').value === 'week');
    q('#r-ends').hidden = p === 'none';
    q('#r-until-wrap').hidden = q('#r-end-type').value !== 'date';
    q('#r-count-wrap').hidden = q('#r-end-type').value !== 'count';
  };
  ['#r-rec', '#r-unit', '#r-end-type'].forEach((s) => q(s).addEventListener('change', sync));
  sync();
}

// Reads the Repeat choices. Returns { fields } or { error }.
export function readRecurrence(root, due) {
  const q = (s) => root.querySelector(s);
  const none = { recur_freq: null, recur_interval: 1, recur_weekdays: null, recur_end_type: 'never', recur_until: null, recur_count: null };
  const p = q('#r-rec').value;
  if (p === 'none') return { fields: none };
  if (!due) return { error: 'A repeating item needs a due date.' };

  const presets = { day: ['day', 1], week: ['week', 1], biweek: ['week', 2], month: ['month', 1], year: ['year', 1] };
  let freq, interval = 1, weekdays = null;
  if (p === 'custom') {
    freq = q('#r-unit').value;
    interval = Math.floor(Number(q('#r-n').value));
    if (!(interval >= 1)) return { error: 'Repeat every must be 1 or more.' };
    if (freq === 'week') {
      const picked = [...q('#r-wds').querySelectorAll('.toggle.on')].map((b) => Number(b.dataset.wd));
      weekdays = picked.length ? picked : null;
    }
  } else [freq, interval] = presets[p];

  const endT = q('#r-end-type').value;
  let until = null, count = null;
  if (endT === 'date') {
    until = q('#r-until').value;
    if (!until) return { error: 'Please choose an end date for the repeat.' };
    if (until < due) return { error: 'The repeat must end on or after the due date.' };
  }
  if (endT === 'count') {
    count = Math.floor(Number(q('#r-count').value));
    if (!(count >= 1)) return { error: 'Number of times must be 1 or more.' };
  }
  return { fields: { recur_freq: freq, recur_interval: interval, recur_weekdays: weekdays, recur_end_type: endT, recur_until: until, recur_count: count } };
}

// After completing a repeating item: its next due date, or null if the repeat has ended.
// "count" repeats shrink by one each time so they stop at the right place.
export function nextDue(item) {
  const series = { ...item, start_date: item.due_date };
  let i = 0;
  let next = null;
  for (const d of occurrenceDates(series)) {
    if (i++ === 1) { next = d; break; }
  }
  if (!next) return null;
  return { date: next, count: item.recur_end_type === 'count' ? item.recur_count - 1 : item.recur_count };
}
