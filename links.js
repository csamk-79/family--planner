// Makes web addresses in text clickable. Everything else is escaped first, so it is safe.
import { esc } from './ui.js';

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const TRAIL = /[.,;:!?)\]}]+$/;
const hrefOf = (u) => (/^www\./i.test(u) ? 'https://' + u : u);

function split(raw) {
  const m = raw.match(TRAIL);
  const trail = m ? m[0] : '';
  return { url: trail ? raw.slice(0, -trail.length) : raw, trail };
}

// Text -> HTML with tappable links (opens in a new tab).
export function linkify(text) {
  const s = String(text == null ? '' : text);
  const parts = [];
  let last = 0;
  for (const m of s.matchAll(URL_RE)) {
    const { url, trail } = split(m[0]);
    parts.push(esc(s.slice(last, m.index)));
    parts.push(`<a href="${esc(hrefOf(url))}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>${esc(trail)}`);
    last = m.index + m[0].length;
  }
  parts.push(esc(s.slice(last)));
  return parts.join('');
}

// Every web address found in some text, as { href, label }.
export function extractLinks(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text || '').matchAll(URL_RE)) {
    const href = hrefOf(split(m[0]).url);
    if (seen.has(href)) continue;
    seen.add(href);
    let label = href;
    try { label = new URL(href).hostname.replace(/^www\./, ''); } catch (e) { /* keep full text */ }
    out.push({ href, label });
  }
  return out;
}
