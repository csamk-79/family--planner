// US holidays, worked out by the app itself (no internet needed, never out of date).
// Federal holidays plus popular ones people plan around. Shown on their actual date.
import { pad, parseISO } from './recur.js';

// Styles for holiday rows.
if (typeof document !== 'undefined') {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = 'holidays.css';
  document.head.appendChild(css);
}

const iso = (y, m0, d) => `${y}-${pad(m0 + 1)}-${pad(d)}`;

// The nth given weekday of a month (weekday: 0=Sun..6=Sat). n = 1..4
function nthWeekday(y, m0, weekday, n) {
  const first = new Date(y, m0, 1).getDay();
  return iso(y, m0, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
}

// The last given weekday of a month.
function lastWeekday(y, m0, weekday) {
  const last = new Date(y, m0 + 1, 0);
  return iso(y, m0, last.getDate() - ((last.getDay() - weekday + 7) % 7));
}

// Easter Sunday (standard calendar calculation).
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(y, month - 1, day);
}

const cache = new Map();

export function holidaysFor(y) {
  if (cache.has(y)) return cache.get(y);
  const F = (date, title, emoji) => ({ date, title, emoji, federal: true });
  const P = (date, title, emoji) => ({ date, title, emoji, federal: false });
  const list = [
    F(iso(y, 0, 1), "New Year's Day", '🎆'),
    F(nthWeekday(y, 0, 1, 3), 'Martin Luther King Jr. Day', '✊'),
    P(iso(y, 1, 14), "Valentine's Day", '❤️'),
    F(nthWeekday(y, 1, 1, 3), "Presidents' Day", '🇺🇸'),
    P(iso(y, 2, 17), "St. Patrick's Day", '☘️'),
    P(easter(y), 'Easter Sunday', '🐣'),
    P(nthWeekday(y, 4, 0, 2), "Mother's Day", '💐'),
    F(lastWeekday(y, 4, 1), 'Memorial Day', '🇺🇸'),
    F(iso(y, 5, 19), 'Juneteenth', '✊'),
    P(nthWeekday(y, 5, 0, 3), "Father's Day", '👔'),
    F(iso(y, 6, 4), 'Independence Day', '🎇'),
    F(nthWeekday(y, 8, 1, 1), 'Labor Day', '🇺🇸'),
    F(nthWeekday(y, 9, 1, 2), 'Columbus Day', '🇺🇸'),
    P(iso(y, 9, 31), 'Halloween', '🎃'),
    F(iso(y, 10, 11), 'Veterans Day', '🎖️'),
    F(nthWeekday(y, 10, 4, 4), 'Thanksgiving', '🦃'),
    P(iso(y, 11, 24), 'Christmas Eve', '🎄'),
    F(iso(y, 11, 25), 'Christmas Day', '🎄'),
    P(iso(y, 11, 31), "New Year's Eve", '🥂'),
  ];
  cache.set(y, list);
  return list;
}

// Holiday entries between two dates, shaped like calendar items.
export function holidayOccurrences(from, to) {
  const out = [];
  const y0 = parseISO(from).getFullYear();
  const y1 = parseISO(to).getFullYear();
  for (let y = y0; y <= y1; y++) {
    for (const h of holidaysFor(y)) {
      if (h.date >= from && h.date <= to) {
        out.push({ kind: 'holiday', date: h.date, title: h.title, emoji: h.emoji, federal: h.federal, start_time: null, end_time: null, assignee_ids: [] });
      }
    }
  }
  return out;
}
