// Calendar screen: Day / Week / Month views, person filter, and the event editor.
import { state } from './db.js';
import { esc, toast } from './ui.js';
import { addDays, addMonths, startOfWeek, parseISO, todayISO, fmtDay, describeRecurrence, MONTH_NAMES, DOW } from './recur.js';
import { itemsBetween, workEntriesBetween, loadEvents, createEvent, saveEdit, deleteOccurrence } from './events.js';
import { openSheet, choose, itemRow, peopleFor } from './parts.js';
import { workBodyHTML, wireWork, openWorkEditor } from './work.js';
import { buildSpans } from './spans.js';
import { renderBirthdays } from './birthdays.js';
import { reminders } from './lists.js';

const ui = { view: null, date: todayISO(), member: 'all' };
let host = null;
let shown = [];
let workEntries = [];

const cap = (s) => s[0].toUpperCase() + s.slice(1);
const rerender = () => { if (host && host.isConnected) renderCalendar(host); };

// Called from Home's "Open calendar" so the calendar starts on today.
export function resetCalendar() { ui.date = todayISO(); ui.view = null; ui.member = 'all'; }

function rangeFor() {
  const d = ui.date;
  const dt = parseISO(d);
  if (ui.view === 'day') return { from: d, to: d, label: `${DOW[dt.getDay()]}, ${MONTH_NAMES[dt.getMonth()].slice(0, 3)} ${dt.getDate()}, ${dt.getFullYear()}` };
  if (ui.view === 'week' || ui.view === 'work') {
    const s = startOfWeek(d);
    const e = addDays(s, 6);
    return { from: s, to: e, label: `${fmtDay(s).slice(5)} – ${fmtDay(e).slice(5)}` };
  }
  const gridStart = startOfWeek(d.slice(0, 8) + '01');
  return { from: gridStart, to: addDays(gridStart, 41), label: `${MONTH_NAMES[dt.getMonth()]} ${dt.getFullYear()}` };
}

export function renderCalendar(el) {
  host = el;
  if (!ui.view) ui.view = (state.settings && state.settings.default_calendar_view) || 'month';
  const range = rangeFor();
  const isWork = ui.view === 'work';
  const isBday = ui.view === 'birthdays';
  shown = isWork || isBday ? [] : itemsBetween(range.from, range.to, ui.member);
  workEntries = isWork ? workEntriesBetween(range.from, range.to) : [];

  el.innerHTML = `
    <div class="cal-controls">
      <div class="seg" role="radiogroup" aria-label="Calendar view" style="grid-template-columns:1fr 1fr 1.1fr 1fr 1.6fr">
        ${['day', 'week', 'month', 'work', 'birthdays'].map((v) => `<button class="seg-btn" role="radio" aria-checked="${ui.view === v}" data-view="${v}">${cap(v)}</button>`).join('')}
      </div>
      ${isBday ? '' : `<div class="cal-nav">
        <button class="icon-btn sm" data-nav="-1" aria-label="Previous">‹</button>
        <span class="cal-label">${esc(range.label)}</span>
        <button class="icon-btn sm" data-nav="1" aria-label="Next">›</button>
        <button class="chip-btn" data-nav="today">Today</button>
      </div>`}
      ${isWork || isBday ? '' : `<div class="filter">
        <button class="chip-btn ${ui.member === 'all' ? 'on' : ''}" data-member="all">Everyone</button>
        ${state.profiles.map((p) => `<button class="chip-btn ${ui.member === p.id ? 'on' : ''}" data-member="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`).join('')}
      </div>`}
    </div>
    <div class="cal-body">${isBday ? '<div id="bday-box"></div>' : isWork ? workBodyHTML(range, workEntries, ui.date) : bodyHTML(range)}</div>
    ${isBday ? '' : '<button class="fab" id="add-ev" aria-label="Add event">+</button>'}`;
  if (isBday) renderBirthdays(el.querySelector('#bday-box'));

  el.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { ui.view = b.dataset.view; rerender(); }));
  el.querySelectorAll('[data-member]').forEach((b) => b.addEventListener('click', () => { ui.member = b.dataset.member; rerender(); }));
  el.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => {
    const n = b.dataset.nav;
    if (n === 'today') ui.date = todayISO();
    else {
      const k = Number(n);
      ui.date = ui.view === 'day' ? addDays(ui.date, k) : ui.view === 'week' || ui.view === 'work' ? addDays(ui.date, 7 * k) : addMonths(ui.date, k);
    }
    rerender();
  }));
  el.querySelectorAll('[data-date]').forEach((b) => b.addEventListener('click', () => { ui.date = b.dataset.date; rerender(); }));
  el.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => { ui.date = b.dataset.goto; ui.view = 'day'; rerender(); }));
  el.querySelectorAll('.ev[data-idx]').forEach((b) => b.addEventListener('click', () => openItem(shown[Number(b.dataset.idx)])));
  if (isWork) wireWork(el, workEntries, { onSelect: (d) => { ui.date = d; rerender(); }, onSaved: rerender });
  const addBtn = el.querySelector('#add-ev');
  if (addBtn) addBtn.addEventListener('click', () => (isWork ? openWorkEditor(null, { date: ui.date }, rerender) : openEditor(null)));
}

const itemsOn = (date) => shown.filter((i) => i.date === date);
const rows = (list) => list.map((i) => itemRow(i, shown.indexOf(i))).join('');

function bodyHTML(range) {
  if (ui.view === 'day') {
    const list = itemsOn(ui.date);
    return `<section class="card">${list.length ? rows(list) : '<p class="empty-line">Nothing scheduled.</p>'}</section>`;
  }
  if (ui.view === 'week') {
    return Array.from({ length: 7 }, (_, i) => {
      const d = addDays(range.from, i);
      const list = itemsOn(d);
      return `<section class="card ${d === todayISO() ? 'today-card' : ''}">
        <button class="day-head" data-goto="${d}">${esc(fmtDay(d))}${d === todayISO() ? ' · Today' : ''}</button>
        ${list.length ? rows(list) : '<p class="empty-line">Nothing scheduled.</p>'}</section>`;
    }).join('');
  }
  // Month grid + the selected day's list underneath.
  // A daily repeat with an end date (a trip, a break) is drawn as one colored line instead of dots.
  const month = ui.date.slice(0, 7);
  const spans = buildSpans(shown, range.from, 6, (it) => peopleFor(it).map((p) => p.color));
  const cells = Array.from({ length: 42 }, (_, i) => {
    const d = addDays(range.from, i);
    const list = itemsOn(d);
    const lanes = spans.rowLanes[Math.floor(i / 7)] || 0;
    const dots = list.filter((it) => !spans.hidden.has(it)).slice(0, 4).map((it) => `<i class="${it.kind === 'birthday' ? 'bd' : ''}" style="${dotStyle(it)}"></i>`).join('') + (list.length > 4 ? '<b>+</b>' : '');
    const lines = (spans.byDate.get(d) || []).map((s) => `<i style="position:absolute;left:0;right:0;bottom:${4 + s.lane * 7}px;height:5px;background:${lineBg(s.colors)};border-radius:${s.capL ? 3 : 0}px ${s.capR ? 3 : 0}px ${s.capR ? 3 : 0}px ${s.capL ? 3 : 0}px"></i>`).join('');
    return `<button class="cell ${d.slice(0, 7) === month ? '' : 'dim'} ${d === todayISO() ? 'today' : ''} ${d === ui.date ? 'sel' : ''}" data-date="${d}" style="position:relative;${lanes ? `padding-bottom:${6 + lanes * 7}px` : ''}" aria-label="${esc(fmtDay(d))}, ${list.length} items">
      <span class="n">${Number(d.slice(8))}</span><span class="dots">${dots}</span>${lines}</button>`;
  }).join('');
  const list = itemsOn(ui.date);
  return `<section class="card grid-card">
      <div class="dow">${DOW.map((x) => `<span>${x}</span>`).join('')}</div>
      <div class="grid">${cells}</div></section>
    <section class="card"><h2 class="day-title">${esc(fmtDay(ui.date))}</h2>
      ${list.length ? rows(list) : '<p class="empty-line">Nothing scheduled.</p>'}</section>`;
}

// The color of a line: one color, or the colors stacked when it is for several people.
function lineBg(colors) {
  if (!colors.length) return '#8b93a7';
  if (colors.length === 1) return colors[0];
  const step = 100 / colors.length;
  return `linear-gradient(180deg,${colors.map((x, i) => `${x} ${i * step}% ${(i + 1) * step}%`).join(',')})`;
}

function dotStyle(item) {
  const colors = peopleFor(item).map((p) => p.color);
  if (!colors.length) return '';
  if (colors.length === 1) return `background:${colors[0]}`;
  const step = 100 / colors.length;
  return `background:linear-gradient(90deg,${colors.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(',')})`;
}

function openItem(item) {
  if (!item) return;
  if (item.event && reminders.editByEvent(item.event.id)) return; // a reminder on the calendar opens the reminder screen
  if (item.kind === 'birthday') { ui.view = 'birthdays'; rerender(); return; }
  if (item.kind === 'work') { ui.view = 'work'; ui.date = item.date; rerender(); return; }
  openEditor(item);
}

// ---------- Event editor ----------
function presetFor(ev) {
  if (!ev || !ev.recur_freq) return 'none';
  const n = ev.recur_interval || 1;
  if (ev.recur_weekdays && ev.recur_weekdays.length) return 'custom';
  if (ev.recur_freq === 'day' && n === 1) return 'day';
  if (ev.recur_freq === 'week' && n === 1) return 'week';
  if (ev.recur_freq === 'week' && n === 2) return 'biweek';
  if (ev.recur_freq === 'month' && n === 1) return 'month';
  if (ev.recur_freq === 'year' && n === 1) return 'year';
  return 'custom';
}

function openEditor(occ) {
  const ev = occ ? occ.event : null;
  const v = occ
    ? { title: occ.title, description: occ.description || '', date: occ.date, start: occ.start_time, end: occ.end_time, who: occ.assignee_ids || [] }
    : { title: '', description: '', date: ui.date, start: null, end: null, who: [] };
  const preset = presetFor(ev);
  const unit = ev && ev.recur_freq ? ev.recur_freq : 'week';
  const wds = (ev && ev.recur_weekdays) || [];
  const endType = ev ? ev.recur_end_type : 'never';

  const sheet = openSheet(occ ? 'Edit event' : 'New event', `
    <label>Name <input id="e-title" maxlength="120" autocomplete="off" value="${esc(v.title)}"></label>
    <label>Date <input id="e-date" type="date" value="${v.date}"></label>
    <div id="e-times">
      <div class="row">
        <label>Starts <input id="e-start" type="time" value="${v.start ? v.start.slice(0, 5) : ''}"></label>
        <label>Ends (optional) <input id="e-end" type="time" value="${v.end ? v.end.slice(0, 5) : ''}"></label>
      </div>
      <p class="hint">Leave the start time empty for an all-day event.</p>
    </div>
    <label>Details (optional) <textarea id="e-desc" rows="3">${esc(v.description)}</textarea></label>

    <p class="label-line">Who is it for? <span class="hint">Pick anyone, or nobody for the whole family.</span></p>
    <div class="toggles" id="e-who">${state.profiles.map((p) => `<button type="button" class="chip-btn toggle ${v.who.includes(p.id) ? 'on' : ''}" aria-pressed="${v.who.includes(p.id)}" data-id="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`).join('')}</div>

    <label>Repeat <select id="e-rec">
      ${[['none', 'Does not repeat'], ['day', 'Every day'], ['week', 'Every week'], ['biweek', 'Every 2 weeks'], ['month', 'Every month'], ['year', 'Every year'], ['custom', 'Custom…']]
        .map(([k, t]) => `<option value="${k}" ${preset === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <div id="e-custom" hidden>
      <div class="row"><label>Every <input id="e-n" type="number" inputmode="numeric" min="1" max="99" value="${ev && ev.recur_interval ? ev.recur_interval : 1}"></label>
        <label>Unit <select id="e-unit">${[['day', 'days'], ['week', 'weeks'], ['month', 'months'], ['year', 'years']].map(([k, t]) => `<option value="${k}" ${unit === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
      <div id="e-wds" class="toggles" hidden>${DOW.map((d, i) => `<button type="button" class="chip-btn toggle ${wds.includes(i) ? 'on' : ''}" aria-pressed="${wds.includes(i)}" data-wd="${i}">${d}</button>`).join('')}</div>
      <label class="inline-box" id="e-pd-wrap" hidden><input type="checkbox" id="e-pd" ${ev && ev.weekday_times ? 'checked' : ''}> Different times on each day</label>
      <div id="e-pd-rows" hidden></div>
    </div>
    <div id="e-ends" hidden>
      <label>Ends <select id="e-end-type">${[['never', 'Never'], ['date', 'On a date'], ['count', 'After a number of times']].map(([k, t]) => `<option value="${k}" ${endType === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label id="e-until-wrap" hidden>End date <input id="e-until" type="date" value="${ev && ev.recur_until ? ev.recur_until : ''}"></label>
      <label id="e-count-wrap" hidden>Number of times <input id="e-count" type="number" inputmode="numeric" min="1" max="999" value="${ev && ev.recur_count ? ev.recur_count : 10}"></label>
    </div>
    ${ev && ev.recur_freq ? `<p class="hint">Currently: ${esc(describeRecurrence(ev))}. Repeat changes apply when you choose "This and future" or "Entire series".</p>` : ''}
    <button class="btn" id="e-save">Save</button>
    ${occ ? '<button class="btn danger" id="e-del">Delete</button>' : ''}`);

  const q = (s) => sheet.body.querySelector(s);

  // Different start/end times on each chosen weekday (e.g. soccer Mon/Wed 6-7pm, Sat 9-10am).
  const pdTimes = {}; // remembers what was typed for each weekday while the screen is open
  Object.entries((ev && ev.weekday_times) || {}).forEach(([d, t]) => { pdTimes[d] = { start: t.start || '', end: t.end || '' }; });
  const chosenDays = () => [...q('#e-wds').querySelectorAll('.toggle.on')].map((b) => Number(b.dataset.wd)).sort((a, b) => a - b);
  const drawPerDay = () => {
    const box = q('#e-pd-rows');
    box.querySelectorAll('.pd-row').forEach((r) => { pdTimes[r.dataset.wd] = { start: r.querySelector('.pd-start').value, end: r.querySelector('.pd-end').value }; });
    box.innerHTML = '<p class="hint">Start and end time for each day (the end is optional).</p>' + chosenDays().map((d) => {
      const t = pdTimes[d] || { start: q('#e-start').value, end: q('#e-end').value };
      return `<div class="pd-row" data-wd="${d}" style="display:grid;grid-template-columns:48px 1fr 1fr;gap:8px;align-items:center;margin-top:8px">
        <strong>${DOW[d]}</strong>
        <input type="time" class="pd-start" value="${esc(t.start || '')}" aria-label="${DOW[d]} starts" style="margin:0">
        <input type="time" class="pd-end" value="${esc(t.end || '')}" aria-label="${DOW[d]} ends" style="margin:0"></div>`;
    }).join('');
  };
  const sync = () => {
    const p = q('#e-rec').value;
    q('#e-custom').hidden = p !== 'custom';
    q('#e-wds').hidden = !(p === 'custom' && q('#e-unit').value === 'week');
    q('#e-ends').hidden = p === 'none';
    q('#e-until-wrap').hidden = q('#e-end-type').value !== 'date';
    q('#e-count-wrap').hidden = q('#e-end-type').value !== 'count';
    const canPerDay = p === 'custom' && q('#e-unit').value === 'week' && chosenDays().length > 0;
    const perDay = canPerDay && q('#e-pd').checked;
    q('#e-pd-wrap').hidden = !canPerDay;
    q('#e-pd-rows').hidden = !perDay;
    q('#e-times').hidden = perDay;
    if (perDay) drawPerDay();
  };
  q('#e-pd').addEventListener('change', sync);
  q('#e-wds').addEventListener('click', () => sync()); // runs after a weekday chip was switched on or off
  ['#e-rec', '#e-unit', '#e-end-type'].forEach((s) => q(s).addEventListener('change', sync));
  sheet.body.querySelectorAll('.toggle').forEach((b) => b.addEventListener('click', () => {
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
  }));
  sync();

  const collect = () => {
    const title = q('#e-title').value.trim();
    const date = q('#e-date').value;
    if (!title) return { error: 'Please enter a name for the event.' };
    if (!date) return { error: 'Please choose a date.' };

    const p = q('#e-rec').value;
    const freqs = { day: ['day', 1], week: ['week', 1], biweek: ['week', 2], month: ['month', 1], year: ['year', 1] };
    let freq = null, interval = 1, weekdays = null;
    if (p === 'custom') {
      freq = q('#e-unit').value;
      interval = Math.floor(Number(q('#e-n').value));
      if (!(interval >= 1)) return { error: 'Repeat every must be 1 or more.' };
      if (freq === 'week') {
        const picked = [...q('#e-wds').querySelectorAll('.toggle.on')].map((b) => Number(b.dataset.wd));
        weekdays = picked.length ? picked : null;
      }
    } else if (freqs[p]) [freq, interval] = freqs[p];

    // Times: one set for every day, or (for chosen weekdays) a set for each day.
    let start = q('#e-start').value || null;
    let end = q('#e-end').value || null;
    let weekdayTimes = null;
    if (freq === 'week' && weekdays && q('#e-pd').checked) {
      weekdayTimes = {};
      for (const row of q('#e-pd-rows').querySelectorAll('.pd-row')) {
        const d = row.dataset.wd;
        const s = row.querySelector('.pd-start').value || null;
        const e = row.querySelector('.pd-end').value || null;
        if (!s) return { error: `Add a start time for ${DOW[Number(d)]}.` };
        if (e && e <= s) return { error: `The end time must be after the start time on ${DOW[Number(d)]}.` };
        weekdayTimes[d] = { start: s, end: e };
      }
      const first = Math.min(...Object.keys(weekdayTimes).map(Number));
      start = weekdayTimes[first].start; // the event's own time is its first day's time
      end = weekdayTimes[first].end;
    } else {
      if (end && !start) return { error: 'Add a start time, or clear the end time.' };
      if (start && end && end <= start) return { error: 'The end time must be after the start time.' };
    }

    let endT = 'never', until = null, count = null;
    if (freq) {
      endT = q('#e-end-type').value;
      if (endT === 'date') {
        until = q('#e-until').value;
        if (!until) return { error: 'Please choose an end date for the repeat.' };
        if (until < date) return { error: 'The repeat must end on or after the event date.' };
      }
      if (endT === 'count') {
        count = Math.floor(Number(q('#e-count').value));
        if (!(count >= 1)) return { error: 'Number of times must be 1 or more.' };
      }
    }
    return {
      fields: {
        title, description: q('#e-desc').value.trim() || null, start_date: date, start_time: start, end_time: end,
        weekday_times: weekdayTimes,
        assignee_ids: [...q('#e-who').querySelectorAll('.toggle.on')].map((b) => b.dataset.id),
        recur_freq: freq, recur_interval: interval, recur_weekdays: weekdays,
        recur_end_type: endT, recur_until: until, recur_count: count,
      },
    };
  };

  const finish = async (msg, kind = '') => {
    sheet.close();
    try { await loadEvents(); } catch (e) { /* offline */ }
    rerender();
    if (msg) toast(msg, kind);
  };
  const failed = async (e) => {
    if (e.conflict) await finish('Someone changed this at the same time. Showing the latest version.', 'bad');
    else toast("Couldn't save. Check your connection and try again.", 'bad');
  };

  q('#e-save').addEventListener('click', async () => {
    const r = collect();
    if (r.error) return toast(r.error, 'bad');
    const btn = q('#e-save');
    btn.disabled = true;
    try {
      if (!occ) await createEvent(r.fields);
      else {
        let scope = 'series';
        if (ev.recur_freq) {
          scope = await choose({
            title: 'Change repeating event',
            message: 'Which events should this change apply to?',
            choices: [{ label: 'This event only', value: 'this' }, { label: 'This and future events', value: 'future' }, { label: 'Entire series', value: 'series' }],
          });
          if (!scope) { btn.disabled = false; return; }
        }
                // Changing just one day of a per-day event: use the times typed for that weekday.
        if (scope === 'this' && r.fields.weekday_times) {
          const t = r.fields.weekday_times[String(parseISO(occ.originalDate).getDay())];
          if (t) { r.fields.start_time = t.start; r.fields.end_time = t.end || null; }
        }
        await saveEdit(scope, occ, r.fields);
      }
      await finish('Saved.');
    } catch (e) { await failed(e); } finally { btn.disabled = false; }
  });

  if (occ) {
    q('#e-del').addEventListener('click', async () => {
      let scope = 'series';
      if (ev.recur_freq) {
        scope = await choose({
          title: 'Delete repeating event',
          choices: [{ label: 'This event only', value: 'this', kind: 'danger' }, { label: 'This and future events', value: 'future', kind: 'danger' }, { label: 'Entire series', value: 'series', kind: 'danger' }],
        });
      } else {
        scope = await choose({ title: 'Delete this event?', choices: [{ label: 'Delete', value: 'series', kind: 'danger' }] });
      }
      if (!scope) return;
      try { await deleteOccurrence(scope, occ); await finish('Deleted.'); } catch (e) { await failed(e); }
    });
  }
}
