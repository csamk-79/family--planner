// Shopping: one list with categories inside it. Quick add, check off, a Done list you
// can review and clear, and a manager for adding / renaming / reordering categories.
import { sb, state } from './db.js';
import { esc, toast } from './ui.js';
import { openSheet, choose, peopleFor } from './parts.js';
import { linkify, extractLinks } from './links.js';

// Styles for the shopping screens.
if (typeof document !== 'undefined') {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = 'shopping.css';
  document.head.appendChild(css);
}

export const store = { cats: [], items: [] };
const ui = { tab: 'all', addCat: null, showDone: false, draft: { name: '', who: [] } };
let host = null;
let homeHost = null;
let managerRefresh = null;

const conflict = () => Object.assign(new Error('conflict'), { conflict: true });
const catOf = (id) => store.cats.find((c) => c.id === id);
const findItem = (id) => store.items.find((i) => i.id === id);
const now = () => new Date().toISOString();
const rerender = () => { if (host && host.isConnected) renderShopping(host); };
const refreshAll = () => {
  rerender();
  if (homeHost && homeHost.isConnected) homeCard(homeHost);
  if (managerRefresh) managerRefresh();
};

// ---------- Data ----------
export async function loadShopping() {
  const [c, i] = await Promise.all([
    sb.from('shopping_categories').select('*').is('deleted_at', null).order('sort_order'),
    sb.from('shopping_items').select('*').is('deleted_at', null).order('created_at'),
  ]);
  if (c.error) throw c.error;
  if (i.error) throw i.error;
  store.cats = c.data;
  store.items = i.data.filter((it) => c.data.some((cat) => cat.id === it.category_id));
}

export function subscribeShopping(onChange) {
  const reload = async () => { try { await loadShopping(); onChange(); } catch (e) { /* offline */ } };
  return sb.channel('shopping')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'shopping_items' }, reload)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'shopping_categories' }, reload)
    .subscribe();
}

// Changes only if nobody else changed the row since we loaded it.
async function updateRow(table, row, patch) {
  const { data, error } = await sb.from(table).update(patch).eq('id', row.id).eq('version', row.version).select();
  if (error) throw error;
  if (!data.length) throw conflict();
}

async function reloadAndShow(msg, kind) {
  try { await loadShopping(); } catch (e) { /* offline */ }
  refreshAll();
  if (msg) toast(msg, kind);
}

function failed(e) {
  if (e.conflict) return reloadAndShow('Someone changed this at the same time. Showing the latest version.', 'bad');
  toast("Couldn't save. Check your connection and try again.", 'bad');
  return null;
}

// ---------- Rows ----------
function rowHTML(item, { done = false, editable = true, showCat = false } = {}) {
  const people = peopleFor(item);
  const bar = people.length ? `<span class="bar">${people.map((p) => `<i style="background:${esc(p.color)}"></i>`).join('')}</span>` : '';
  const who = people.map((p) => `<span class="mini" style="--c:${esc(p.color)}">${esc(p.emoji)}</span>`).join('');
  const cat = catOf(item.category_id);
  return `<div class="li ${done ? 'done' : ''}">
    <button type="button" class="check ${done ? 'on' : ''}" data-check="${item.id}" aria-label="${done ? 'Put back on the list' : 'Check off'}">${done ? '✓' : ''}</button>
    ${bar}
    <div class="li-main" ${editable ? `data-open="${item.id}"` : ''}>
      <span class="li-title">${linkify(item.name)}</span>
      ${showCat && cat ? `<span class="li-sub">${esc(cat.name)}</span>` : ''}
    </div>
    ${who ? `<span class="who">${who}</span>` : ''}
  </div>`;
}

function wireRows(root, editable) {
  root.querySelectorAll('[data-check]').forEach((b) => b.addEventListener('click', () => toggle(b.dataset.check, b)));
  if (editable) {
    root.querySelectorAll('[data-open]').forEach((m) => m.addEventListener('click', (e) => {
      if (e.target.closest('a')) return; // a tapped link opens the website, not the editor
      openItemEditor(findItem(m.dataset.open));
    }));
  }
}

async function toggle(id, button) {
  const item = findItem(id);
  if (!item) return;
  if (button) button.disabled = true;
  try {
    await updateRow('shopping_items', item, { completed_at: item.completed_at ? null : now() });
    await reloadAndShow();
  } catch (e) { await failed(e); if (button) button.disabled = false; }
}

// ---------- Screen ----------
export function renderShopping(el) {
  // Remember what was being typed, so a live update never wipes it.
  const hadFocus = document.activeElement && document.activeElement.id === 'sh-name';
  const caret = hadFocus ? document.activeElement.selectionStart : null;

  host = el;
  const cats = store.cats;
  if (ui.tab !== 'all' && !catOf(ui.tab)) ui.tab = 'all';
  const inScope = (it) => ui.tab === 'all' || it.category_id === ui.tab;
  const open = store.items.filter((it) => !it.completed_at && inScope(it));
  const done = store.items.filter((it) => it.completed_at && inScope(it)).sort((a, b) => b.completed_at.localeCompare(a.completed_at));
  const addCatId = ui.tab !== 'all' ? ui.tab : (catOf(ui.addCat) ? ui.addCat : cats[0] && cats[0].id);
  const addCat = catOf(addCatId);

  if (!cats.length) {
    el.innerHTML = `<section class="card empty"><h2>No categories yet</h2><p class="hint">Add a category to start your list.</p><button class="btn" id="sh-manage">Manage categories</button></section>`;
    el.querySelector('#sh-manage').addEventListener('click', openCategoryManager);
    return;
  }

  const showCats = ui.tab === 'all' ? cats : cats.filter((c) => c.id === ui.tab);
  const groups = showCats.map((cat) => ({ cat, list: open.filter((i) => i.category_id === cat.id) })).filter((g) => g.list.length);

  el.innerHTML = `
    <div class="sh-tabs">
      <button class="chip-btn ${ui.tab === 'all' ? 'on' : ''}" data-tab="all">All</button>
      ${cats.map((c) => `<button class="chip-btn ${ui.tab === c.id ? 'on' : ''}" data-tab="${c.id}">${esc(c.name)} (${store.items.filter((i) => !i.completed_at && i.category_id === c.id).length})</button>`).join('')}
    </div>
    <section class="card add-card">
      <div class="add-row">
        <input id="sh-name" maxlength="120" autocomplete="off" enterkeyhint="done" placeholder="Add an item…">
        <button class="btn small" id="sh-add">Add</button>
      </div>
      ${ui.tab === 'all' ? `<label class="add-cat">Add to <select id="sh-cat">${cats.map((c) => `<option value="${c.id}" ${c.id === addCatId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}
      ${addCat && addCat.allows_assignment ? `<p class="label-line">For (optional)</p>
        <div class="toggles tight" id="sh-who">${state.profiles.map((p) => { const on = ui.draft.who.includes(p.id); return `<button type="button" class="chip-btn toggle ${on ? 'on' : ''}" aria-pressed="${on}" data-id="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`; }).join('')}</div>` : ''}
    </section>
    ${groups.length
      ? `<section class="card">${groups.map((g) => `${ui.tab === 'all' ? `<h3 class="cat-h">${esc(g.cat.name)}</h3>` : ''}${g.list.map((i) => rowHTML(i)).join('')}`).join('')}</section>`
      : '<section class="card"><p class="empty-line">Nothing needed. 🎉</p></section>'}
    ${done.length ? `<section class="card">
      <button class="done-head" id="sh-done-toggle" aria-expanded="${ui.showDone}">Done (${done.length}) <span>${ui.showDone ? '▾' : '▸'}</span></button>
      ${ui.showDone ? done.map((i) => rowHTML(i, { done: true, showCat: ui.tab === 'all' })).join('') + '<button class="btn ghost" id="sh-clear">Clear done items</button>' : ''}
    </section>` : ''}`;

  const input = el.querySelector('#sh-name');
  input.value = ui.draft.name;
  input.addEventListener('input', () => { ui.draft.name = input.value; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addItem(addCatId); } });
  if (hadFocus) { input.focus(); if (caret != null) input.setSelectionRange(caret, caret); }
  el.querySelector('#sh-add').addEventListener('click', () => addItem(addCatId));
  const sel = el.querySelector('#sh-cat');
  if (sel) sel.addEventListener('change', () => { ui.addCat = sel.value; rerender(); });
  el.querySelectorAll('#sh-who .toggle').forEach((b) => b.addEventListener('click', () => {
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
    ui.draft.who = [...el.querySelectorAll('#sh-who .toggle.on')].map((x) => x.dataset.id);
  }));
  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { ui.tab = b.dataset.tab; rerender(); }));
  const dt = el.querySelector('#sh-done-toggle');
  if (dt) dt.addEventListener('click', () => { ui.showDone = !ui.showDone; rerender(); });
  const clear = el.querySelector('#sh-clear');
  if (clear) clear.addEventListener('click', () => clearDone(done));
  wireRows(el, true);
}

async function addItem(catId) {
  const name = ui.draft.name.trim();
  const cat = catOf(catId);
  if (!name) { toast('Type an item first.', 'bad'); return; }
  if (!cat) return;
  const who = cat.allows_assignment ? ui.draft.who : [];
  const { error } = await sb.from('shopping_items').insert({ category_id: cat.id, name, assignee_ids: who });
  if (error) { toast("Couldn't add it. Check your connection and try again.", 'bad'); return; }
  ui.draft.name = '';
  ui.addCat = cat.id;
  try { await loadShopping(); } catch (e) { /* offline */ }
  refreshAll();
  const input = host && host.querySelector('#sh-name');
  if (input) input.focus(); // keep the keyboard open for the next item
}

async function clearDone(done) {
  const ok = await choose({
    title: `Clear ${done.length} done item${done.length === 1 ? '' : 's'}?`,
    message: 'They will be removed from the list.',
    choices: [{ label: 'Clear them', value: true, kind: 'danger' }],
  });
  if (!ok) return;
  const { error } = await sb.from('shopping_items').update({ deleted_at: now() }).in('id', done.map((i) => i.id));
  if (error) { toast("Couldn't clear them. Please try again.", 'bad'); return; }
  await reloadAndShow('Cleared.');
}

// A short "still needed" list for the Home screen.
export function homeCard(el) {
  homeHost = el;
  const open = store.items.filter((i) => !i.completed_at);
  el.innerHTML = `<section class="card">
    <div class="card-head"><h2>Shopping</h2><a class="link" href="#/shopping">Open list</a></div>
    ${open.length
      ? open.slice(0, 6).map((i) => rowHTML(i, { editable: false, showCat: true })).join('') + (open.length > 6 ? `<p class="empty-line">+${open.length - 6} more</p>` : '')
      : '<p class="empty-line">Nothing needed right now.</p>'}
  </section>`;
  wireRows(el, false);
}

// ---------- Item editor ----------
function openItemEditor(item) {
  if (!item) return;
  const sheet = openSheet('Edit item', `
    <label>Item <input id="i-name" maxlength="120" autocomplete="off" value="${esc(item.name)}"></label>
    <div id="i-links" class="links-box" hidden></div>
    <label>Category <select id="i-cat">${store.cats.map((c) => `<option value="${c.id}" ${c.id === item.category_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <div id="i-who-wrap" hidden>
      <p class="label-line">For (optional)</p>
      <div class="toggles tight" id="i-who">${state.profiles.map((p) => { const on = (item.assignee_ids || []).includes(p.id); return `<button type="button" class="chip-btn toggle ${on ? 'on' : ''}" aria-pressed="${on}" data-id="${p.id}" style="--c:${esc(p.color)}"><span class="dot"></span>${esc(p.emoji)} ${esc(p.display_name)}</button>`; }).join('')}</div>
    </div>
    <button class="btn" id="i-save">Save</button>
    <button class="btn danger" id="i-del">Delete</button>`);
  const q = (s) => sheet.body.querySelector(s);

  const syncWho = () => { const c = catOf(q('#i-cat').value); q('#i-who-wrap').hidden = !(c && c.allows_assignment); };
  q('#i-cat').addEventListener('change', syncWho);
  syncWho();
  sheet.body.querySelectorAll('.toggle').forEach((b) => b.addEventListener('click', () => {
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
  }));

  const refreshLinks = () => {
    const links = extractLinks(q('#i-name').value);
    const box = q('#i-links');
    box.hidden = !links.length;
    box.innerHTML = links.length
      ? '<p class="label-line">Links (tap to open)</p>' + links.map((l) => `<a class="linkpill" href="${esc(l.href)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join('')
      : '';
  };
  q('#i-name').addEventListener('input', refreshLinks);
  refreshLinks();

  q('#i-save').addEventListener('click', async () => {
    const name = q('#i-name').value.trim();
    if (!name) return toast('Please enter an item.', 'bad');
    const cat = catOf(q('#i-cat').value);
    const who = cat.allows_assignment ? [...q('#i-who').querySelectorAll('.toggle.on')].map((b) => b.dataset.id) : [];
    const btn = q('#i-save');
    btn.disabled = true;
    try {
      await updateRow('shopping_items', item, { name, category_id: cat.id, assignee_ids: who });
      sheet.close();
      await reloadAndShow('Saved.');
    } catch (e) { sheet.close(); await failed(e); } finally { btn.disabled = false; }
  });

  q('#i-del').addEventListener('click', async () => {
    const ok = await choose({ title: 'Delete this item?', choices: [{ label: 'Delete', value: true, kind: 'danger' }] });
    if (!ok) return;
    try { await updateRow('shopping_items', item, { deleted_at: now() }); sheet.close(); await reloadAndShow('Deleted.'); } catch (e) { sheet.close(); await failed(e); }
  });
}

// ---------- Category manager (opened from Settings) ----------
export function openCategoryManager() {
  const sheet = openSheet('Shopping categories', '<div id="cm"></div>');
  const box = sheet.body.querySelector('#cm');
  const maxOrder = () => store.cats.reduce((m, c) => Math.max(m, c.sort_order || 0), 0);

  const draw = () => {
    box.innerHTML = `
      <p class="hint">Rename, reorder, or remove categories. Changes apply for both of you.</p>
      ${store.cats.map((c, i) => `<div class="cm-row" data-id="${c.id}">
        <input class="cm-name" maxlength="40" value="${esc(c.name)}" aria-label="Category name">
        <label class="cm-assign"><input type="checkbox" class="cm-who" ${c.allows_assignment ? 'checked' : ''}> Can be for a person</label>
        <div class="cm-actions">
          <button class="chip-btn" data-act="up" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
          <button class="chip-btn" data-act="down" ${i === store.cats.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
          <button class="chip-btn bad" data-act="del">Remove</button>
        </div>
      </div>`).join('')}
      <p class="label-line">Add a category</p>
      <div class="add-row"><input id="cm-new" maxlength="40" autocomplete="off" placeholder="New category name"><button class="btn small" id="cm-add">Add</button></div>`;

    box.querySelectorAll('.cm-row').forEach((row) => {
      const cat = () => catOf(row.dataset.id);
      row.querySelector('.cm-name').addEventListener('change', async (e) => {
        const name = e.target.value.trim();
        if (!name) { e.target.value = cat().name; return; }
        if (name === cat().name) return;
        try { await updateRow('shopping_categories', cat(), { name }); await reloadAndShow('Saved.'); } catch (err) { await failed(err); }
      });
      row.querySelector('.cm-who').addEventListener('change', async (e) => {
        try { await updateRow('shopping_categories', cat(), { allows_assignment: e.target.checked }); await reloadAndShow('Saved.'); } catch (err) { await failed(err); }
      });
      row.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', async () => {
        const i = store.cats.findIndex((c) => c.id === row.dataset.id);
        if (b.dataset.act === 'del') return removeCategory(cat());
        const j = b.dataset.act === 'up' ? i - 1 : i + 1;
        const a = store.cats[i];
        const o = store.cats[j];
        if (!a || !o) return;
        try {
          // Swap places. If both share a number, nudge one so the order really changes.
          const aOrder = a.sort_order === o.sort_order ? o.sort_order + (j > i ? 1 : -1) : o.sort_order;
          await updateRow('shopping_categories', a, { sort_order: aOrder });
          await updateRow('shopping_categories', o, { sort_order: a.sort_order });
          await reloadAndShow();
        } catch (err) { await failed(err); }
      }));
    });
    box.querySelector('#cm-add').addEventListener('click', async () => {
      const input = box.querySelector('#cm-new');
      const name = input.value.trim();
      if (!name) return toast('Type a category name first.', 'bad');
      const { error } = await sb.from('shopping_categories').insert({ name, allows_assignment: false, sort_order: maxOrder() + 1 });
      if (error) { toast("Couldn't add it. Please try again.", 'bad'); return; }
      await reloadAndShow('Added.');
    });
  };

  async function removeCategory(cat) {
    const items = store.items.filter((i) => i.category_id === cat.id);
    const ok = await choose({
      title: `Remove "${cat.name}"?`,
      message: items.length ? `This also removes the ${items.length} item${items.length === 1 ? '' : 's'} in it.` : '',
      choices: [{ label: 'Remove', value: true, kind: 'danger' }],
    });
    if (!ok) return;
    try {
      if (items.length) {
        const r = await sb.from('shopping_items').update({ deleted_at: now() }).eq('category_id', cat.id);
        if (r.error) throw r.error;
      }
      await updateRow('shopping_categories', cat, { deleted_at: now() });
      await reloadAndShow('Removed.');
    } catch (err) { await failed(err); }
  }

  managerRefresh = () => { if (box.isConnected) draw(); else managerRefresh = null; };
  draw();
      }
