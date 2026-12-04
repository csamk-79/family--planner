// Home: today's events (birthdays included), outstanding reminders, to-dos and shopping.
import { todayISO, parseISO } from './recur.js';
import { itemsBetween } from './events.js';
import { itemRow } from './parts.js';
import { resetCalendar } from './calendar.js';
import { reminders, tasks } from './lists.js';
import { homeCard as shoppingCard } from './shopping.js';

export function renderHome(el) {
  const t = todayISO();
  const items = itemsBetween(t, t);
  const dateText = parseISO(t).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  el.innerHTML = `
    <p class="greet">${dateText}</p>
    <section class="card">
      <div class="card-head"><h2>Today's events</h2><a class="link" href="#/calendar" id="open-cal">Open calendar</a></div>
      ${items.length ? items.map((i) => itemRow(i, 0, false)).join('') : '<p class="empty-line">Nothing scheduled today.</p>'}
    </section>
    <div id="home-reminders"></div>
    <div id="home-tasks"></div>
    <div id="home-shopping"></div>`;

  el.querySelector('#open-cal').addEventListener('click', resetCalendar);
  reminders.homeCard(el.querySelector('#home-reminders'));
  tasks.homeCard(el.querySelector('#home-tasks'));
  shoppingCard(el.querySelector('#home-shopping'));
}
