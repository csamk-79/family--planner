// App startup, login, header, bottom navigation and routing.
import { sb, state, loadProfiles, loadSettings, subscribe } from './db.js';
import { esc, icon, applyTheme, getLocalTheme } from './ui.js';
import { renderSettings } from './settings.js';
import { SECTIONS, LOADERS, SUBSCRIBERS } from './sections.js';

const root = document.getElementById('app');

// A star for the Events tab (the shared icon set has no star).
const tabIcon = (id, size) => (id === 'events'
  ? `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>`
  : icon(id, size));

// Extra styles for Calendar, Birthdays, Home and pop-ups.
const extraCss = document.createElement('link');
extraCss.rel = 'stylesheet';
extraCss.href = 'planner.css';
document.head.appendChild(extraCss);

const TABS = [
  { id: 'home', label: 'Home', title: 'Home' },
  { id: 'calendar', label: 'Calendar', title: 'Calendar' },
  { id: 'reminders', label: 'Reminders', title: 'Reminders' },
  { id: 'todo', label: 'To-do', title: 'To-do' },
  { id: 'shopping', label: 'Shopping', title: 'Shopping' },
  { id: 'notes', label: 'Notes', title: 'Notes' },
  { id: 'events', label: 'Events', title: 'Events' },
];

// What each unfinished section will contain (shown honestly until it is built).
const COMING = {
  reminders: 'Things to remember with optional due dates, priorities and a completed history.',
  todo: 'Household and personal tasks with assignments, due dates and priorities.',
  shopping: 'Groceries, household supplies, personal and miscellaneous lists that sync live.',
  notes: 'Shared notes with search, pinning and photos.',
};

let channels = [];
let started = false;

function stopListening() {
  channels.forEach((c) => sb.removeChannel(c));
  channels = [];
}

// ---------- Startup ----------
async function boot() {
  applyTheme(getLocalTheme());
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  try {
    const { data } = await sb.auth.getSession();
    if (!data.session) return showLogin();
    await startApp(data.session.user);
  } catch (e) {
    showProblem("Can't reach the server. Check your connection and try again.");
  }
}

sb.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') {
    started = false;
    stopListening();
    showLogin();
  }
});

async function startApp(user) {
  state.user = user;
  await Promise.all([loadProfiles(), loadSettings(), ...LOADERS.map((load) => load())]);
  if (!state.me) {
    root.innerHTML = `
      <main class="center-card">
        <h1>Almost there</h1>
        <p>This login isn't connected to a family profile yet. Ask whoever set up the app to link it.</p>
        <button class="btn ghost" id="so">Sign out</button>
      </main>`;
    document.getElementById('so').onclick = () => sb.auth.signOut();
    return;
  }
  applyTheme(state.settings.theme);
  renderShell();
  renderRoute();
  if (!started) {
    started = true;
    window.addEventListener('hashchange', () => renderRoute());
    document.addEventListener('visibilitychange', refreshIfVisible);
  }
  stopListening();
  const onLive = () => renderRoute({ keepScroll: true, live: true });
  channels = [subscribe(onLive), ...SUBSCRIBERS.map((s) => s(onLive))];
}

async function refreshIfVisible() {
  if (document.visibilityState !== 'visible' || !state.user) return;
  try {
    await Promise.all([loadProfiles(), ...LOADERS.map((load) => load())]);
    renderRoute({ keepScroll: true, live: true });
  } catch (e) { /* offline */ }
}

// ---------- Screens ----------
function showProblem(msg) {
  root.innerHTML = `
    <main class="center-card">
      <h1>Hmm</h1>
      <p>${esc(msg)}</p>
      <button class="btn" id="retry">Try again</button>
    </main>`;
  document.getElementById('retry').onclick = () => location.reload();
}

function showLogin() {
  root.innerHTML = `
    <main class="center-card">
      <img src="icon-192.png" alt="" width="72" height="72" class="logo">
      <h1>Family Planner</h1>
      <p class="hint">Sign in to your family's shared space.</p>
      <form id="login" class="stack">
        <label class="stack">Email
          <input id="email" type="email" autocomplete="username" required>
        </label>
        <label class="stack">Password
          <input id="password" type="password" autocomplete="current-password" required>
        </label>
        <p id="login-error" class="error" role="alert"></p>
        <button class="btn" id="login-btn" type="submit">Sign in</button>
      </form>
    </main>`;
  document.getElementById('login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('login-btn');
    const err = document.getElementById('login-error');
    btn.disabled = true;
    err.textContent = '';
    const { data, error } = await sb.auth.signInWithPassword({
      email: document.getElementById('email').value.trim(),
      password: document.getElementById('password').value,
    });
    if (error) {
      err.textContent = /invalid/i.test(error.message)
        ? "That email and password didn't match."
        : "Couldn't sign in: " + error.message;
      btn.disabled = false;
      return;
    }
    try { await startApp(data.user); }
    catch (ex) { showProblem("Signed in, but couldn't load your family's data. Check your connection."); }
  });
}

function renderShell() {
  root.innerHTML = `
    <header class="top">
      <button class="icon-btn" id="back" aria-label="Back" hidden>${icon('back')}</button>
      <h1 id="title">Home</h1>
      <a class="icon-btn" href="#/settings" id="gear" aria-label="Settings">${icon('settings')}</a>
    </header>
    <main id="view" class="view"></main>
    <nav class="tabs" aria-label="Main">
      ${TABS.map((t) => `<a class="tab" href="#/${t.id}" data-id="${t.id}">${tabIcon(t.id, 22)}<span>${t.label}</span></a>`).join('')}
    </nav>`;
  document.getElementById('back').onclick = () => { location.hash = '#/home'; };
}

function currentRoute() {
  const r = location.hash.replace(/^#\/?/, '') || 'home';
  return r === 'settings' || TABS.some((t) => t.id === r) ? r : 'home';
}

function renderRoute({ keepScroll = false, live = false } = {}) {
  const view = document.getElementById('view');
  if (!view) return;
  const id = currentRoute();
  const inSettings = id === 'settings';

  document.getElementById('title').textContent = inSettings ? 'Settings' : TABS.find((t) => t.id === id).title;
  document.getElementById('back').hidden = !inSettings;
  document.getElementById('gear').hidden = inSettings;
  document.querySelectorAll('.tab').forEach((a) => {
    if (a.dataset.id === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });

  // Don't wipe what someone is typing in when a live update arrives.
  if (live && document.querySelector('.sheet-overlay')) return;
  if (live && inSettings && document.activeElement && document.activeElement.closest('.profile-card, #new-pass')) return;

  const top = view.scrollTop;
  if (inSettings) renderSettings(view);
  else if (SECTIONS[id]) SECTIONS[id].render(view);
  else renderComingSoon(view, id);
  view.scrollTop = keepScroll ? top : 0;
}

function renderComingSoon(el, id) {
  const tab = TABS.find((t) => t.id === id);
  el.innerHTML = `
    <section class="card empty">
      ${icon(id, 40)}
      <h2>${esc(tab.title)} comes next</h2>
      <p class="hint">${esc(COMING[id])}</p>
    </section>`;
}

boot();
