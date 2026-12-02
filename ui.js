// Small shared helpers: HTML escaping, icons, toast messages, light/dark theme.

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Keeps only the first emoji/character a person types into an emoji box.
export function firstEmoji(str) {
  const t = (str || '').trim();
  if (!t) return '';
  if (window.Intl && Intl.Segmenter) {
    for (const s of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t)) return s.segment;
  }
  return Array.from(t)[0];
}

const ICONS = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  reminders: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
  todo: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
  shopping: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.5 12h11L21 7H6"/>',
  notes: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h7"/>',
  birthdays: '<rect x="3" y="10" width="18" height="11" rx="2"/><path d="M12 10v11M3 14h18"/><path d="M12 10c-3 0-4-4-1.5-4C12.5 6 12 10 12 10zm0 0c3 0 4-4 1.5-4C11.5 6 12 10 12 10z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
};

export function icon(name, size = 24) {
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

let toastTimer;
export function toast(msg, kind = '') {
  let t = document.getElementById('toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    t.setAttribute('role', 'status');
    document.body.appendChild(t);
  }
  t.className = 'show ' + kind;
  t.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 3800);
}

// ---- Theme ----
// The real preference is saved per person in the database (user_settings).
// This phone also keeps a copy so the right theme shows instantly on startup.
const THEME_KEY = 'fp-theme';
export function getLocalTheme() {
  const v = localStorage.getItem(THEME_KEY);
  return ['light', 'dark', 'system'].includes(v) ? v : 'system';
}
export function applyTheme(pref) {
  if (!['light', 'dark', 'system'].includes(pref)) pref = 'system';
  try { localStorage.setItem(THEME_KEY, pref); } catch (e) { /* ignore */ }
  document.documentElement.dataset.theme = pref;
  const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#14161c' : '#f6f4ef');
}
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(getLocalTheme()));
