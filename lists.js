// The two lists built from the shared engine. To add another list later, add one more makeList here.
import { makeList } from './checklist.js';

export const reminders = makeList({
  table: 'reminders',
  route: 'reminders',
  noun: 'reminder',
  addToCalendar: true,
  emailReminder: true,
  dueTime: true,
  openLabel: 'Open',
  homeTitle: 'Reminders',
  emptyOpen: 'Nothing to remember right now.',
  emptyDone: 'No finished reminders yet.',
  homeEmpty: 'Nothing outstanding.',
});

export const tasks = makeList({
  table: 'tasks',
  route: 'todo',
  noun: 'task',
  openLabel: 'To do',
  homeTitle: 'To-do',
  emptyOpen: 'Nothing left to do. 🎉',
  emptyDone: 'No finished tasks yet.',
  homeEmpty: 'Nothing outstanding.',
});
