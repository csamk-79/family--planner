// One engine for both Reminders and To-do (they work the same way).
// makeList(config) gives back: render(el), load(), subscribe(cb), homeCard(el).
import { sb, state } from './db.js';
import { esc, toast } from './ui.js';
import { todayISO, toISO, parseISO, dayDiff, fmtDay, fmtTime, describeRecurrence } from './recur.js';
import { openSheet, choose, peopleFor } from './parts.js';
import { linkify, extractLinks } from './links.js';
import { recurrenceHTML, wireRecurrence, readRecurrence, nextDue } from './recurform.js';
import { passesFilters, store as eventStore, loadEvents, saveEdit } from './events.js';
import { emailHTML, wireEmail, readEmail } from './emailopt.js';
import { openAddToCalendar, openCalendarTime, removeFromCalendar, buildEventUpdate, recurOf } from './addcal.js';

// Extra styles for these lists.
const css = document.createElement('link');
css.rel = 'stylesheet';
css.href = 'lists.css';
document.head.appendChild(css);

const PRI_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
const PRI_ORDER = { high: 0, medium: 1, low: 2 };
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const conflict = () => Object.assign(new Error('conflict'), { conflict: true });

// Soonest due first (no date last), then by priority.
const openSort = (a, b) =>
  (a.due_date || '9999').localeCompare(b.due_date || '9999') ||
  (a.due_time || '').localeCompare(b.due_time || '') ||
  PRI_ORDER[a.priority] - PRI_ORDER[b.priority] ||
  a.title.localeCompare(b.title);

function dueInfo(item) {
  if (!item.due_date) return null;
  const today = todayISO();
  const diff = dayDiff(today, item.due_date);
  const y = parseISO(item.due_date).getFullYear();
  const when = fmtDay(item.due_date) + (y !== parseISO(today).getFullYear() ? `, ${y}` : '');
  const at = item.due_time ? ` · ${fmtTime(item.due_time)}` : '';
  if (diff < 0) return { text: `Overdue · ${when}${at}`, overdue: true };
  if (diff === 0) return { text: `Due today${at}` };
  if (diff === 1) return { text: `Due tomorrow${at}` };
  return { text: `Due ${when}${at}` };
}

export function makeList(cfg) {
  const store = { items: [] };
  const ui = { tab: 'open', member: 'all' };
  let host = null;
  let homeHost = null;
  const find = (id) => store.items.find((i) => i.id === id);
  const rerender = () => { if (host && host.isConnected) render(host); };
  const refreshAll = () => { rerender(); if (homeHost && homeHost.isConnected) homeCard(homeHost); };

  // ---------- Data ----------
  async function load() {
    const { data, error } = await sb.from(cfg.table).select('*').is('deleted_at', null);
    if (error) throw error;
    store.items = data;
  }

  function subscribe(onChange) {
    return sb.channel(cfg.table)
      .on('postgres_changes', { event: '*', schema: 'public', table: cfg.table }, async () => {
        try { await load(); onChange(); } catch (e) { /* offline */ }
      })
      .subscribe();
  }

  // Updates only if nobody else changed the item since we loaded it.
  async function update(item, patch) {
    const { data, error } = await sb.from(cfg.table).update(patch).eq('id', item.id).eq('version', item.version).select();
    if (error) throw error;
    if (!data.length) throw conflict();
  }

  // Mark done (or not done). A repeating item moves to its next due date and
  // leaves a finished copy in the Done list.
  async function setDone(item, done) {
    if (done && item.recur_freq && item.due_date) {
      const next = nextDue(item);
      if (next) {
        const patch = { due_date: next.date };
        if (item.recur_end_type === 'count') patch.recur_count = next.count;
        await update(item, patch);
        const copy = await sb.from(cfg.table).insert({
          title: item.title, details: item.details, due_date: item.due_date, due_time: item.due_time, priority: item.priority,
          assignee_ids: item.assignee_ids, completed_at: new Date().toISOString(),
        });
        if (copy.error) throw copy.error;
        return { next: next.date };
      }
    }
    await update(item, { completed_at: done ? new Date().toISOString() : null });
    return {};
  }

  async function toggle(id, button) {
    const item = find(id);
    if (!item) return;
    if (button) button.disabled = true;
    try {
      const r = await setDone(item, !item.completed_at);
      await load();
      refreshAll();
      if (r.next) toast(`Done. The next one is due ${fmtDay(r.next)}.`);
    } catch (e) {
      if (e.conflict) {
        toast('Someone else just changed this. Showing the latest version.', 'bad');
        try { await load(); } catch (_) { /* ignore */ }
        refreshAll();
      } else {
        toast("Couldn't update. Check your connection and try again.", 'bad');
        if (button) button.disabled = false;
      }
    }
  }

  // ---------- Rows ----------
  function rowHTML(item, { done = false, editable = true } = {}) {
    const people = peopleFor(item);
    const bar = people.length ? people.map((p) => `<i style="background:${esc(p.color)}"></i>`).join('') : '<i></i>';
    const who = people.map((p) => `<span class="mini" style="--c:${esc(p.color)}">${esc(p.emoji)}</span>`).join('');
    const info = done ? { text: 'Done ' + fmtDay(toISO(new Date(item.completed_at))) } : dueInfo(item);
    return `<div class="li ${done ? 'done' : ''}">
      <button type="button" class="check ${done ? 'on' : ''}" data-check="${item.id}" aria-label="${done ? 'Mark as not done' : 'Mark as done'}">${done ? '✓' : ''}</button>
      <span class="bar">${bar}</span>
      <div class="li-main" ${editable ? `data-open="${item.id}"` : ''}>
        <span class="li-title">${linkify(item.title)}</span>
        ${item.details ? `<span class="li-details">${linkify(item.details)}</span>` : ''}
        <span class="li-sub">
          <span class="pri ${item.priority}">${PRI_LABEL[item.priority] || ''}</span>
          ${info ? `<span class="${info.overdue ? 'overdue-text' : ''}">${esc(info.text)}</span>` : ''}
          ${item.recur_freq ? `<span>↻ ${esc(describeRecurrence(item))}</span>` : ''}
        </span>
      </div>
      ${who ? `<span class="who">${who}</span>` : ''}
    </div>`;
  }

  function wireRows(root, editable) {
    root.querySelectorAll('[data-check]').forEach((b) => b.addEventListener('click', () => toggle(b.dataset.check, b)));
    if (editable) {
      root.querySelectorAll('[data-open]').forEach((m) => m.addEventListener('click', (e) => {
        if (e.target.closest('a')) return; // tapping a link opens the website, not the editor
        openEditor(find(m.dataset.open));
      }));
    }
  }

  // ---------- Screen ----------
  function render(el) {
    host = el;
    const open = store.items.filter((i) => !i.completed_at && passesFilters(i, ui.member)).sort(openSort);
    const done = store.items.filter((i) => i.completed_at && passesFilters(i, ui.member)).sort((a, b) => b.completed_at.localeCompare(a.completed_at));
    const isOpen = ui.tab === 'open';
    const list = isOpen ? open : done;

    el.innerHTML = `
      <div class="seg two">
        <button class="seg-btn" role="radio" aria-checked="${isOpen}" data-tab="open">${cfg.openLabel} (${open.length})</button>
        <button class="seg-btn" role="radio" aria-checked="${!isOpen}" data-tab="done">Done (${done.length})</button>
      </div>
      <div class="filter fl">
        <button class="chip-btn ${ui.member === 'all' ? 'on' : ''}" data-member="all">Everyone</button>
        ${state.profiles.map((p) => `<button class="chip-btn ${ui.member === p.id ? 'on' : ''}" data-member="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`).join('')}
      </div>
      <section class="card">
        ${list.length ? list.map((i) => rowHTML(i, { done: !isOpen })).join('') : `<p class="empty-line">${isOpen ? cfg.emptyOpen : cfg.emptyDone}</p>`}
      </section>
      <button class="fab" id="add-li" aria-label="Add ${cfg.noun}">+</button>`;

    el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { ui.tab = b.dataset.tab; rerender(); }));
    el.querySelectorAll('[data-member]').forEach((b) => b.addEventListener('click', () => { ui.member = b.dataset.member; rerender(); }));
    el.querySelector('#add-li').addEventListener('click', () => openEditor(null));
    wireRows(el, true);
  }

  // A short list for the Home screen.
  function homeCard(el) {
    homeHost = el;
    const open = store.items.filter((i) => !i.completed_at && passesFilters(i, 'all')).sort(openSort);
    el.innerHTML = `<section class="card">
      <div class="card-head"><h2>${cfg.homeTitle}</h2><a class="link" href="#/${cfg.route}">See all</a></div>
      ${open.length
        ? open.slice(0, 5).map((i) => rowHTML(i, { editable: false })).join('') + (open.length > 5 ? `<p class="empty-line">+${open.length - 5} more</p>` : '')
        : `<p class="empty-line">${cfg.homeEmpty}</p>`}
    </section>`;
    wireRows(el, false);
  }

  // ---------- Editor ----------
  function openEditor(item) {
    const v = item || { title: '', details: '', due_date: '', priority: 'medium', assignee_ids: [] };
    const sheet = openSheet(item ? `Edit ${cfg.noun}` : `New ${cfg.noun}`, `
      <label>${cap(cfg.noun)} <input id="x-title" maxlength="200" autocomplete="off" value="${esc(v.title)}"></label>
      <label>Details (optional) <textarea id="x-details" rows="3">${esc(v.details || '')}</textarea></label>
      <div id="x-links" class="links-box" hidden></div>
      <div class="row">
        <label>Due date (optional) <input id="x-due" type="date" value="${esc(v.due_date || '')}"></label>
        <label>Priority <select id="x-pri">${['high', 'medium', 'low'].map((k) => `<option value="${k}" ${v.priority === k ? 'selected' : ''}>${PRI_LABEL[k]}</option>`).join('')}</select></label>
      </div>
      ${cfg.dueTime ? `<label>Due time (optional) <input id="x-time" type="time" value="${esc(v.due_time ? v.due_time.slice(0, 5) : '')}"></label>` : ''}
      <p class="label-line">Who is it for? <span class="hint">Pick anyone, or nobody for the whole family.</span></p>
      <div class="toggles" id="x-who">${state.profiles.map((p) => { const on = (v.assignee_ids || []).includes(p.id); return `<button type="button" class="chip-btn toggle ${on ? 'on' : ''}" aria-pressed="${on}" data-id="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`; }).join('')}</div>
      ${recurrenceHTML(item)}
      ${cfg.addToCalendar ? '<div id="x-calbox" style="margin-top:12px"></div>' : ''}
      ${cfg.emailReminder ? emailHTML(item) : ''}
      <button class="btn" id="x-save">Save</button>
      ${item ? '<button class="btn danger" id="x-del">Delete</button>' : ''}`);
    const q = (s) => sheet.body.querySelector(s);

    // Calendar link (reminders only): the reminder remembers its calendar event.
    const evOf = () => (calEventId ? eventStore.events.find((e) => e.id === calEventId) : null);
    let calEventId = cfg.addToCalendar && item && item.calendar_event_id ? item.calendar_event_id : null;
    if (calEventId && !evOf()) calEventId = null; // the event was deleted on the calendar
    const timeNow = () => (cfg.dueTime ? q('#x-time').value || null : null);
    // When the reminder is on the calendar, the calendar event's time is the starting point.
    const evTime = () => { const e = evOf(); return e && e.start_time ? e.start_time.slice(0, 5) : null; };
    const syncTimeFromEvent = (full) => {
      if (!cfg.dueTime || !evOf()) return;
      const t = evTime();
      if (t || full) q('#x-time').value = t || '';
    };
    syncTimeFromEvent(false); // opening: take the event's time if it has one
    const readForm = () => ({
      title: q('#x-title').value.trim(),
      details: q('#x-details').value.trim() || null,
      due: q('#x-due').value || null,
      who: [...q('#x-who').querySelectorAll('.toggle.on')].map((b) => b.dataset.id),
      time: timeNow(),
    });
    // What the reminder looked like when it was last in step with its event.
    let base = calEventId && item
      ? { title: item.title, details: item.details || null, due: item.due_date, who: item.assignee_ids || [], rec: recurOf(item), time: evTime() }
      : null;

    sheet.body.querySelectorAll('.toggle').forEach((b) => b.addEventListener('click', () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('on', on);
    }));
    wireRecurrence(sheet.body);
    if (cfg.emailReminder) wireEmail(sheet.body);

    // Any web addresses typed above show up here as tappable links.
    const refreshLinks = () => {
      const links = extractLinks(q('#x-title').value + '\n' + q('#x-details').value);
      const box = q('#x-links');
      box.hidden = !links.length;
      box.innerHTML = links.length
        ? '<p class="label-line">Links (tap to open)</p>' + links.map((l) => `<a class="linkpill" href="${esc(l.href)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join('')
        : '';
    };
    q('#x-title').addEventListener('input', refreshLinks);
    q('#x-details').addEventListener('input', refreshLinks);
    refreshLinks();

    // Calendar box: "Add to calendar", or (once it is on the calendar) its time and a remove option.
    const calBox = q('#x-calbox');
    const onAddCal = () => {
      const f = readForm();
      if (!f.title) return toast(`Please enter a ${cfg.noun} first.`, 'bad');
      if (!f.due) return toast('Choose a due date first, then add it to the calendar.', 'bad');
      const rec = readRecurrence(sheet.body, f.due);
      if (rec.error) return toast(rec.error, 'bad');
      openAddToCalendar({
        title: f.title, details: f.details, date: f.due, who: f.who, repeat: rec.fields, time: f.time,
        onAdded: async (id) => {
          calEventId = id;
          syncTimeFromEvent(true); // the reminder takes the event's time (the one just chosen, or a linked event's own)
          base = { title: f.title, details: f.details, due: f.due, who: f.who, rec: rec.fields, time: evTime() }; // the event matches the form as of now
          if (item) { // an already-saved reminder remembers the link right away
            try { await update(item, { calendar_event_id: id, ...(cfg.dueTime ? { due_time: timeNow() } : {}) }); await load(); item = find(item.id) || item; }
                        catch (e) { toast("It's on the calendar, but the link wasn't saved. Please tap Save.", 'bad'); }
          }
          drawCal();
        },
      });
    };
    const forgetLink = async () => {
      calEventId = null;
      base = null;
      if (item) { try { await update(item, { calendar_event_id: null }); await load(); item = find(item.id) || item; } catch (e) { /* saved on Save */ } }
    };
    function drawCal() {
      if (!calBox) return;
      const ev = evOf();
      if (!ev) {
        calEventId = null;
        calBox.innerHTML = '<button type="button" class="btn ghost" id="x-cal">📅 Add to calendar</button>';
        calBox.querySelector('#x-cal').addEventListener('click', onAddCal);
        return;
      }
      const when = `${fmtDay(ev.start_date)} · ${ev.start_time ? fmtTime(ev.start_time) + (ev.end_time ? ' – ' + fmtTime(ev.end_time) : '') : 'All day'}`;
      calBox.innerHTML = `<div><strong>📅 On the calendar</strong><br><span class="hint">${esc(when)}. Saving changes here updates it.</span></div>
        <div class="ph-actions" style="margin-top:8px"><button type="button" class="chip-btn" id="x-cal-time">Change time</button><button type="button" class="chip-btn bad" id="x-cal-rm" style="margin-left:0">Remove from calendar</button></div>`;
      calBox.querySelector('#x-cal-time').addEventListener('click', () => openCalendarTime(ev, async () => {
        syncTimeFromEvent(true); // a time changed here shows on the reminder too
        if (base) base.time = evTime();
        if (item && cfg.dueTime) { try { await update(item, { due_time: timeNow() }); await load(); item = find(item.id) || item; } catch (e) { /* saved on Save */ } }
        drawCal();
      }));
      calBox.querySelector('#x-cal-rm').addEventListener('click', async () => {
        const ok = await choose({ title: 'Remove from the calendar?', message: 'The reminder stays. Only its calendar event is removed.', choices: [{ label: 'Remove', value: true, kind: 'danger' }] });
        if (!ok) return;
        try { await removeFromCalendar(ev); await forgetLink(); toast('Removed from the calendar.'); drawCal(); }
        catch (e) { toast("Couldn't remove it. Please try again.", 'bad'); }
      });
    }
    drawCal();

    const finish = async (msg, kind = '') => {
      sheet.close();
      try { await load(); } catch (e) { /* offline */ }
      refreshAll();
      if (msg) toast(msg, kind);
    };
    const failed = async (e) => {
      if (e.conflict) await finish('Someone changed this at the same time. Showing the latest version.', 'bad');
      else toast("Couldn't save. Check your connection and try again.", 'bad');
    };

    q('#x-save').addEventListener('click', async () => {
      const title = q('#x-title').value.trim();
      const due = q('#x-due').value || null;
      if (!title) return toast(`Please enter a ${cfg.noun}.`, 'bad');
      const rec = readRecurrence(sheet.body, due);
      if (rec.error) return toast(rec.error, 'bad');
      const dueTime = cfg.dueTime ? q('#x-time').value || null : null;
      if (dueTime && !due) return toast('Choose a due date for that time, or clear the time.', 'bad');
      const mail = cfg.emailReminder ? readEmail(sheet.body, due, item) : null;
      if (mail && mail.error) return toast(mail.error, 'bad');
      if (calEventId && !due) return toast('This reminder is on the calendar, so it needs a due date. Add one, or remove it from the calendar first.', 'bad');
      const fields = {
        title, details: q('#x-details').value.trim() || null, due_date: due, priority: q('#x-pri').value,
        assignee_ids: [...q('#x-who').querySelectorAll('.toggle.on')].map((b) => b.dataset.id),
        ...rec.fields,
        ...(cfg.dueTime ? { due_time: dueTime } : {}),
        ...(mail ? mail.fields : {}),
        ...(cfg.addToCalendar ? { calendar_event_id: calEventId } : {}),
      };
      const btn = q('#x-save');
      btn.disabled = true;
      try {
        if (item) await update(item, fields);
        else {
          const { error } = await sb.from(cfg.table).insert(fields);
          if (error) throw error;
        }
        // Keep the calendar event in step: update the existing one, never add another.
        let note = '';
        const ev = evOf();
        if (ev && base) {
          const upd = buildEventUpdate(base, { title, details: fields.details, due, who: fields.assignee_ids, rec: rec.fields, time: dueTime }, ev);
          if (upd) {
            try { await saveEdit('series', upd.occ, upd.fields); await loadEvents(); }
            catch (e) { note = ' The calendar event could not be updated.'; }
          }
        }
        await finish('Saved.' + note, note ? 'bad' : '');
      } catch (e) { await failed(e); } finally { btn.disabled = false; }
    });

    if (item) {
      q('#x-del').addEventListener('click', async () => {
        const linked = evOf();
        let alsoCalendar = false;
        if (linked) {
          const pick = await choose({
            title: `Delete this ${cfg.noun}?`,
            message: 'It is on the calendar too.',
            choices: [{ label: 'Delete both', value: 'both', kind: 'danger' }, { label: `Delete the ${cfg.noun} only`, value: 'one', kind: 'danger' }],
          });
          if (!pick) return;
          alsoCalendar = pick === 'both';
        } else {
          const ok = await choose({
            title: `Delete this ${cfg.noun}?`,
            message: item.recur_freq ? 'This also stops it from repeating.' : '',
            choices: [{ label: 'Delete', value: true, kind: 'danger' }],
          });
          if (!ok) return;
        }
        try {
          if (alsoCalendar) await removeFromCalendar(linked);
          await update(item, { deleted_at: new Date().toISOString() });
          await finish('Deleted.');
        } catch (e) { await failed(e); }
      });
    }
  }

  // Opens the editor for the reminder that owns this calendar event (used by the Calendar screen).
  function editByEvent(eventId) {
    const it = store.items.find((i) => i.calendar_event_id === eventId && !i.completed_at);
    if (!it) return false;
    openEditor(it);
    return true;
  }

  return { load, subscribe, render, homeCard, editByEvent };
}
