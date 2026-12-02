// App startup, login, header, bottom navigation and routing.
import { sb, state, loadProfiles, loadSettings, subscribe } from './db.js';
import { esc, icon, toast, applyTheme, getLocalTheme } from './ui.js';
import { renderSettings } from './settings.js';

const root = document.getElementById('app');

const TABS = [
  { id: 'home', label: 'Home', title: 'Home' },
  { id: 'calendar', label: 'Calendar', title: 'Calendar' },
  { id: 'reminders', label: 'Reminders', title: 'Reminders' },
  { id: 'todo', label: 'To-do', title: 'To-do' },
  { id: 'shopping', label: 'Shopping', title: 'Shopping' },
  { id: 'notes', label: 'Notes', title: 'Notes' },
  { id: 'birthdays', label: 'Birthdays', title: 'Birthdays' },
];

// What each section will contain (shown honestly until it is built).
const COMING = {
  calendar: 'Day, week and month views, recurring events, family colors, and birthdays.',
  reminders: 'Things to remember with optional due dates, priorities and a completed history.',
  todo: 'Household and personal tasks with assignments, due dates and priorities.',
  shopping: 'Groceries, household supplies, personal and miscellaneous lists that sync live.',
  notes: 'Shared notes with search, pinning and photos.',
  birthdays: 'Birthdays for family and friends that appear on the calendar automatically.',
};

let channel = null;
let started = false;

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
    if (channel) { sb.removeChannel(channel); channel = null; }
    showLogin();
  }
});

async function startApp(user) {
  state.user = user;
  await Promise.all([loadProfiles(), loadSettings()]);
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
  if (channel) sb.removeChannel(channel);
  channel = subscribe(() => renderRoute({ keepScroll: true, live: true }));
}

async function refreshIfVisible() {
  if (document.visibilityState !== 'visible' || !state.user) return;
  try { await loadProfiles(); renderRoute({ keepScroll: true, live: true }); } catch (e) { /* offline */ }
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
      ${TABS.map((t) => `<a class="tab" href="#/${t.id}" data-id="${t.id}">${icon(t.id, 22)}<span>${t.label}</span></a>`).join('')}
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
  if (live && inSettings && document.activeElement && document.activeElement.closest('.profile-card, #new-pass')) return;

  const top = view.scrollTop;
  if (inSettings) renderSettings(view);
  else if (id === 'home') renderHome(view);
  else renderComingSoon(view, id);
  view.scrollTop = keepScroll ? top : 0;
}

function renderHome(el) {
  el.innerHTML = `
    <section class="card">
      <h2>Our family</h2>
      <div class="chips">
        ${state.profiles.map((p) => `
          <div class="chip" style="--c:${esc(p.color)}">
            <span class="avatar sm">${esc(p.emoji)}</span><span>${esc(p.display_name)}</span>
          </div>`).join('')}
      </div>
      <p class="hint">Colors and names update on both phones as soon as either of you changes them in Settings.</p>
    </section>
    <section class="card soft">
      <h2>Today's dashboard is on its way</h2>
      <p class="hint">Today's events, reminders, tasks and shopping will appear here as each section is built.</p>
    </section>`;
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
