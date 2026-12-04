// Settings screen. Everything here saves to the database (or to your own login).
import { sb, state, loadProfiles, saveProfile, saveSettings } from './db.js';
import { esc, firstEmoji, toast, applyTheme } from './ui.js';
import { APP_VERSION } from './config.js';
import { openCategoryManager } from './shopping.js';
import { openBackupSheet } from './backup.js';

const THEMES = [
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['system', 'Phone default'],
];

export function renderSettings(el) {
  const s = state.settings;
  const hidden = s.hidden_member_ids || [];

  el.innerHTML = `
    <section class="card">
      <h2>Appearance</h2>
      <p class="hint">Saved just for your login. Each of you can choose your own.</p>
      <div class="seg" role="radiogroup" aria-label="Appearance">
        ${THEMES.map(([v, label]) => `<button class="seg-btn" role="radio" aria-checked="${s.theme === v}" data-theme="${v}">${label}</button>`).join('')}
      </div>
    </section>

    <section class="card">
      <h2>Family &amp; Profiles</h2>
      <p class="hint">Tap the emoji box and use your phone's emoji keyboard. Pick any color you like.</p>
      ${state.profiles.map(profileCard).join('')}
    </section>

    <section class="card">
      <h2>Calendar Preferences</h2>
      <div class="row-line"><span>Week starts on</span><strong>Sunday</strong></div>
      <label class="row-line">Default view
        <select id="default-view">
          ${['day', 'week', 'month'].map((v) => `<option value="${v}" ${s.default_calendar_view === v ? 'selected' : ''}>${v[0].toUpperCase() + v.slice(1)}</option>`).join('')}
        </select>
      </label>
      <label class="row-line check">
        <span>Show US holidays</span>
        <input type="checkbox" id="show-holidays" ${s.show_holidays === false ? '' : 'checked'}>
      </label>
      <p class="hint">Show on my calendar:</p>
      ${state.profiles.map((p) => `
        <label class="row-line check" style="--c:${esc(p.color)}">
          <span><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</span>
          <input type="checkbox" class="show-member" data-id="${p.id}" ${hidden.includes(p.id) ? '' : 'checked'}>
        </label>`).join('')}
      <p class="hint">If you turn someone off, items that are only for them are hidden for you.</p>
    </section>

    <section class="card">
      <h2>Shopping Categories</h2>
      <p class="hint">Add, rename, reorder or remove the categories on your Shopping list. Changes apply for both of you.</p>
      <button class="btn" id="manage-cats">Manage categories</button>
    </section>

    <section class="card">
      <h2>Privacy &amp; Security</h2>
      <div class="row-line"><span>Signed in as</span><strong class="wrap">${esc(state.user.email)}</strong></div>
      <p class="hint">Both of you have equal access to all family information. Nobody without a login can see it.</p>
      <label class="stack">New password
        <input id="new-pass" type="password" minlength="8" autocomplete="new-password" placeholder="At least 8 characters">
      </label>
      <button class="btn" id="change-pass">Change password</button>
      <button class="btn ghost" id="sign-out">Sign out</button>
    </section>

    <section class="card">
      <h2>Data &amp; Storage</h2>
      <p class="hint">Download a copy of all your family's information and photos, or restore from one.</p>
      <button class="btn" id="open-backup">Backup &amp; restore</button>
    </section>

    <section class="card">
      <h2>About</h2>
      <div class="row-line"><span>App version</span><strong>${esc(APP_VERSION)}</strong></div>
      <p class="hint">Family Planner is a private app for your household. Changes sync between your phones automatically. If something looks out of date, close and reopen the app.</p>
    </section>
  `;

  // Appearance
  el.querySelectorAll('.seg-btn').forEach((b) =>
    b.addEventListener('click', async () => {
      const v = b.dataset.theme;
      applyTheme(v);
      el.querySelectorAll('.seg-btn').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      try { await saveSettings({ theme: v }); }
      catch (e) { toast("Changed on this phone, but couldn't save it to your account.", 'bad'); }
    })
  );

  // Profiles: look the profile up at click time so we always use the latest version.
  el.querySelectorAll('.profile-card').forEach((card) => {
    const live = () => {
      card.style.setProperty('--c', card.querySelector('.f-color').value);
      card.querySelector('.avatar').textContent = firstEmoji(card.querySelector('.f-emoji').value) || '🙂';
    };
    card.querySelector('.f-color').addEventListener('input', live);
    card.querySelector('.f-emoji').addEventListener('input', live);

    card.querySelector('.f-save').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const profile = state.profiles.find((p) => p.id === card.dataset.id);
      const name = card.querySelector('.f-name').value.trim();
      const emoji = firstEmoji(card.querySelector('.f-emoji').value) || '🙂';
      const color = card.querySelector('.f-color').value;
      if (!name) { toast('Please enter a name.', 'bad'); return; }
      btn.disabled = true;
      try {
        await saveProfile(profile, { display_name: name, emoji, color });
        toast('Saved. The other phone will update automatically.');
      } catch (e) {
        if (e.conflict) {
          toast('Someone just changed this. Showing the latest version; try again.', 'bad');
          try { await loadProfiles(); } catch (_) { /* ignore */ }
          renderSettings(el);
          return;
        }
        toast("Couldn't save. Check your connection and try again.", 'bad');
      } finally { btn.disabled = false; }
    });
  });

  // Calendar preferences
  el.querySelector('#default-view').addEventListener('change', async (e) => {
    try { await saveSettings({ default_calendar_view: e.target.value }); toast('Saved.'); }
    catch (_) { toast("Couldn't save.", 'bad'); }
  });
  el.querySelector('#show-holidays').addEventListener('change', async (e) => {
    try { await saveSettings({ show_holidays: e.target.checked }); toast('Saved.'); }
    catch (_) { toast("Couldn't save.", 'bad'); e.target.checked = !e.target.checked; }
  });
  el.querySelectorAll('.show-member').forEach((cb) =>
    cb.addEventListener('change', async () => {
      const ids = [...el.querySelectorAll('.show-member')].filter((x) => !x.checked).map((x) => x.dataset.id);
      try { await saveSettings({ hidden_member_ids: ids }); toast('Saved.'); }
      catch (_) { toast("Couldn't save.", 'bad'); cb.checked = !cb.checked; }
    })
  );

  el.querySelector('#manage-cats').addEventListener('click', openCategoryManager);
  el.querySelector('#open-backup').addEventListener('click', openBackupSheet);

  // Security
  el.querySelector('#change-pass').addEventListener('click', async () => {
    const input = el.querySelector('#new-pass');
    if (input.value.length < 8) { toast('Use at least 8 characters.', 'bad'); return; }
    const { error } = await sb.auth.updateUser({ password: input.value });
    if (error) { toast(error.message, 'bad'); return; }
    input.value = '';
    toast('Password changed.');
  });
  el.querySelector('#sign-out').addEventListener('click', () => sb.auth.signOut());
}

function profileCard(p) {
  return `
    <div class="profile-card" data-id="${p.id}" style="--c:${esc(p.color)}">
      <div class="avatar">${esc(p.emoji)}</div>
      <div class="fields">
        <label>Name <input class="f-name" maxlength="30" value="${esc(p.display_name)}" autocomplete="off"></label>
        <div class="row">
          <label>Emoji <input class="f-emoji" value="${esc(p.emoji)}" autocomplete="off"></label>
          <label>Color <input class="f-color" type="color" value="${esc(p.color)}"></label>
        </div>
        <button class="btn small f-save">Save</button>
      </div>
      ${p.user_id === state.user.id ? '<span class="you">You</span>' : ''}
    </div>`;
}
