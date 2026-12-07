// The list of finished sections. To add a new section later, import it here.
// render(el)  draws the screen.  LOADERS fetch data at startup.  SUBSCRIBERS listen for live changes.
import { renderHome } from './home.js';
import { renderCalendar } from './calendar.js';
import { renderBirthdays, loadBirthdays, subscribeBirthdays } from './birthdays.js';
import { loadEvents, subscribeEvents } from './events.js';
import { renderInterests, loadInterests, subscribeInterests, openInterestEditor } from './interests.js';
import { reminders, tasks } from './lists.js';
import { renderShopping, loadShopping, subscribeShopping } from './shopping.js';
import { renderNotes, loadNotes, subscribeNotes } from './notes.js';

// The Events tab: the saved events you are interested in, plus its own + button.
function renderEvents(el) {
  el.innerHTML = '<div id="events-box"></div><button class="fab" id="add-iv" aria-label="Add event">+</button>';
  renderInterests(el.querySelector('#events-box'));
  el.querySelector('#add-iv').addEventListener('click', () => openInterestEditor(null));
}

export const SECTIONS = {
  home: { render: renderHome },
  calendar: { render: renderCalendar },
  events: { render: renderEvents },
  birthdays: { render: renderBirthdays }, // old link; Birthdays now lives inside Calendar
  reminders: { render: reminders.render },
  todo: { render: tasks.render },
  shopping: { render: renderShopping },
  notes: { render: renderNotes },
};

export const LOADERS = [loadEvents, loadBirthdays, loadInterests, reminders.load, tasks.load, loadShopping, loadNotes];
export const SUBSCRIBERS = [subscribeEvents, subscribeBirthdays, subscribeInterests, reminders.subscribe, tasks.subscribe, subscribeShopping, subscribeNotes];
