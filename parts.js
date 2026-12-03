// Shared building blocks used by Calendar, Birthdays and Home.
import { state } from './db.js';
import { esc } from './ui.js';
import { fmtTime } from './recur.js';

// A pop-up sheet that slides up over the screen. Returns { body, close }.
export function openSheet(title, bodyHTML) {
  const ov = document.createElement('div');
  ov.className = 'sheet-overlay';
  ov.innerHTML = `
    <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header class="sheet-head"><h2>${esc(title)}</h2><button class="icon-btn close" aria-label="Close">✕</button></header>
      <div class="sheet-body">${bodyHTML}</div>
    </div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.querySelector('.close').addEventListener('click', close);
  return { body: ov.querySelector('.sheet-body'), close };
}

// A small question with buttons. Resolves to the chosen value, or null if cancelled.
export function choose({ title, message = '', choices }) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'sheet-overlay dialog';
    ov.innerHTML = `
      <div class="dialog-box" role="dialog" aria-modal="true">
        <h2>${esc(title)}</h2>
        ${message ? `<p class="hint">${esc(message)}</p>` : ''}
        ${choices.map((c, i) => `<button class="btn ${c.kind || ''}" data-i="${i}">${esc(c.label)}</button>`).join('')}
        <button class="btn ghost" data-i="-1">Cancel</button>
      </div>`;
    ov.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const i = Number(b.dataset.i);
      ov.remove();
      resolve(i >= 0 ? choices[i].value : null);
    });
    document.body.appendChild(ov);
  });
}

const HOLIDAY_COLOR = '#5b8def';

export function peopleFor(item) {
  if (item.kind === 'holiday') return [{ color: HOLIDAY_COLOR, emoji: item.emoji }]; // gives holidays a blue dot on the calendar
  return (item.assignee_ids || []).map((id) => state.profiles.find((p) => p.id === id)).filter(Boolean);
}

// One line in a list of events, birthdays, holidays and work days.
export function itemRow(item, idx = 0, interactive = true) {
  const tag = interactive ? 'button' : 'div';
  const attrs = interactive ? `type="button" data-idx="${idx}"` : '';
  if (item.kind === 'holiday') {
    // Holidays are never editable, so this is always a plain row (not a button).
    return `<div class="ev holiday">
      <span class="bar"><i class="hol"></i></span>
      <span class="ev-main"><span class="ev-title">${esc(item.emoji)} ${esc(item.title)}</span>
      <span class="ev-sub">${item.federal ? 'Federal holiday' : 'Holiday'}</span></span>
    </div>`;
  }
  if (item.kind === 'work') {
    const wp = peopleFor(item);
    const wbar = wp.length ? wp.map((x) => `<i style="background:${esc(x.color)}"></i>`).join('') : '<i class="neutral"></i>';
    const wwho = wp.map((x) => `<span class="mini" style="--c:${esc(x.color)}">${esc(x.emoji)}</span>`).join('');
    const wtime = item.start_time ? fmtTime(item.start_time) + (item.end_time && item.end_time !== item.start_time ? ' – ' + fmtTime(item.end_time) : '') : 'Blocked off';
    return `<${tag} class="ev work" ${attrs}>
      <span class="bar">${wbar}</span>
      <span class="ev-main"><span class="ev-title">💼 Work</span><span class="ev-sub">${esc(wtime)}</span></span>
      ${wwho ? `<span class="who">${wwho}</span>` : ''}
    </${tag}>`;
  }
  if (item.kind === 'birthday') {
    const folks = peopleFor(item);
    const bbar = folks.length ? folks.map((p) => `<i style="background:${esc(p.color)}"></i>`).join('') : '<i class="bd"></i>';
    const bwho = folks.map((p) => `<span class="mini" style="--c:${esc(p.color)}">${esc(p.emoji)}</span>`).join('');
    return `<${tag} class="ev bday" ${attrs}>
      <span class="bar">${bbar}</span>
      <span class="ev-main"><span class="ev-title">🎂 ${esc(item.title)}</span>
      <span class="ev-sub">${item.age ? 'Turns ' + item.age : 'Birthday'}</span></span>
      ${bwho ? `<span class="who">${bwho}</span>` : ''}
    </${tag}>`;
  }
  const people = peopleFor(item);
  const bar = people.length ? people.map((p) => `<i style="background:${esc(p.color)}"></i>`).join('') : '<i class="neutral"></i>';
  const time = item.start_time ? fmtTime(item.start_time) + (item.end_time ? ' – ' + fmtTime(item.end_time) : '') : 'All day';
  const who = people.map((p) => `<span class="mini" style="--c:${esc(p.color)}">${esc(p.emoji)}</span>`).join('');
  return `<${tag} class="ev" ${attrs}>
    <span class="bar">${bar}</span>
    <span class="ev-main"><span class="ev-title">${esc(item.title)}${item.recurring ? ' <em class="rep">↻</em>' : ''}</span>
    <span class="ev-sub">${esc(time)}</span></span>
    ${who ? `<span class="who">${who}</span>` : ''}
  </${tag}>`;
}
