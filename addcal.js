// "Add to calendar" for a reminder: asks about a time, then creates a calendar event.
import { esc, toast } from './ui.js';
import { fmtDay } from './recur.js';
import { openSheet, choose } from './parts.js';
import { createEvent, loadEvents, store } from './events.js';

// repeat = the reminder's repeat settings, so a repeating reminder becomes a repeating event.
export function openAddToCalendar({ title, details, date, who, repeat }) {
  const sheet = openSheet('Add to calendar', `
    <p class="hint"><strong>${esc(title)}</strong><br>${esc(fmtDay(date))}${repeat.recur_freq ? ' · repeats the same way' : ''}</p>
    <label class="inline-box"><input type="checkbox" id="ac-all" checked> All day</label>
    <div class="row" id="ac-times" hidden>
      <label>Starts <input id="ac-start" type="time"></label>
      <label>Ends (optional) <input id="ac-end" type="time"></label>
    </div>
    <button class="btn" id="ac-add">Add to calendar</button>`);
  const q = (s) => sheet.body.querySelector(s);
  q('#ac-all').addEventListener('change', () => { q('#ac-times').hidden = q('#ac-all').checked; });

  q('#ac-add').addEventListener('click', async () => {
    const allDay = q('#ac-all').checked;
    const start = allDay ? null : (q('#ac-start').value || null);
    const end = allDay ? null : (q('#ac-end').value || null);
    if (!allDay && !start) return toast('Pick a start time, or choose All day.', 'bad');
    if (start && end && end <= start) return toast('The end time must be after the start time.', 'bad');

    // A gentle check so the same thing isn't added twice by accident.
    if (store.events.some((e) => !e.work_kind && e.title === title && e.start_date === date)) {
      const ok = await choose({
        title: 'Already on the calendar?',
        message: 'There is already an event with this name on that day.',
        choices: [{ label: 'Add it anyway', value: true }],
      });
      if (!ok) return;
    }

    const btn = q('#ac-add');
    btn.disabled = true;
    try {
      await createEvent({ title, description: details || null, start_date: date, start_time: start, end_time: end, assignee_ids: who, ...repeat });
      try { await loadEvents(); } catch (e) { /* offline: it will appear on the next refresh */ }
      sheet.close();
      toast(`Added to the calendar on ${fmtDay(date)}.`);
    } catch (e) {
      toast("Couldn't add it. Check your connection and try again.", 'bad');
      btn.disabled = false;
    }
  });
}
