// "Email me a reminder" part of the Reminders form: when to send, and to whom.
// The emails themselves are sent by the database (see the email setup in Supabase).
import { state } from './db.js';
import { esc } from './ui.js';

const WHEN = [[0, 'On the due date'], [1, '1 day before'], [2, '2 days before'], [7, '1 week before']];

export function emailHTML(item) {
  const on = !!(item && item.email_time && (item.email_to || []).length);
  const days = item && item.email_days_before != null ? item.email_days_before : 0;
  const time = item && item.email_time ? item.email_time.slice(0, 5) : '08:00';
  const to = on ? item.email_to : (state.me ? [state.me.id] : []);
  const people = state.profiles.filter((p) => p.user_id); // only people with a login have an email address
  return `<div id="x-mailbox" style="margin-top:12px">
    <label class="inline-box"><input type="checkbox" id="x-mail" ${on ? 'checked' : ''}> ✉️ Send an email reminder</label>
    <div id="x-mailopts" ${on ? '' : 'hidden'}>
      <div class="row">
        <label>When <select id="x-mdays">${WHEN.map(([k, t]) => `<option value="${k}" ${Number(days) === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label>Time <input id="x-mtime" type="time" value="${esc(time)}"></label>
      </div>
      <p class="label-line">Email to</p>
      <div class="toggles" id="x-mto">${people.map((p) => `<button type="button" class="chip-btn toggle ${to.includes(p.id) ? 'on' : ''}" aria-pressed="${to.includes(p.id)}" data-id="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`).join('')}</div>
      <p class="hint">Needs a due date. The email arrives within about 5 minutes of that time.</p>
    </div>
  </div>`;
}

export function wireEmail(body) {
  const cb = body.querySelector('#x-mail');
  const box = body.querySelector('#x-mailopts');
  if (cb && box) cb.addEventListener('change', () => { box.hidden = !cb.checked; });
}

// Returns { fields } to save, or { error }.
export function readEmail(body, due, item) {
  if (!body.querySelector('#x-mail').checked) return { fields: { email_to: [], email_days_before: 0, email_time: null } };
  if (!due) return { error: 'An email reminder needs a due date. Add one, or turn the email off.' };
  const to = [...body.querySelectorAll('#x-mto .toggle.on')].map((b) => b.dataset.id);
  if (!to.length) return { error: 'Pick who should get the email.' };
  const time = body.querySelector('#x-mtime').value;
  if (!time) return { error: 'Choose a time for the email.' };
  const days = Number(body.querySelector('#x-mdays').value);
  const same = item && item.email_time && item.email_time.slice(0, 5) === time && item.due_date === due
    && Number(item.email_days_before) === days && [...(item.email_to || [])].sort().join() === [...to].sort().join();
  if (!same) { // a new or changed email time must still be ahead of us (a 12-hour grace period)
    const at = new Date(`${due}T${time}:00`);
    at.setDate(at.getDate() - days);
    if (Date.now() > at.getTime() + 12 * 3600 * 1000) return { error: 'That email time has already passed. Pick a later time or date.' };
  }
  return { fields: { email_to: to, email_days_before: days, email_time: time } };
}
