// The list of finished sections. To add a new section later, import it here.
// render(el)  draws the screen.  LOADERS fetch data at startup.  SUBSCRIBERS listen for live changes.
import { renderHome } from './home.js';
import { renderCalendar } from './calendar.js';
import { renderBirthdays, loadBirthdays, subscribeBirthdays } from './birthdays.js';
import { loadEvents, subscribeEvents } from './events.js';
import { reminders, tasks } from './lists.js';
import { renderShopping, loadShopping, subscribeShopping } from './shopping.js';
import { renderNotes, loadNotes, subscribeNotes } from './notes.js';

export const SECTIONS = {
  home: { render: renderHome },
  calendar: { render: renderCalendar },
  birthdays: { render: renderBirthdays },
  reminders: { render: reminders.render },
  todo: { render: tasks.render },
  shopping: { render: renderShopping },
  notes: { render: renderNotes },
};

export const LOADERS = [loadEvents, loadBirthdays, reminders.load, tasks.load, loadShopping, loadNotes];
export const SUBSCRIBERS = [subscribeEvents, subscribeBirthdays, reminders.subscribe, tasks.subscribe, subscribeShopping, subscribeNotes];
