// Photo tools shared by Notes (and later Birthdays): shrink a photo, upload it to the
// private "photos" storage, show it again later, and view it full screen.
import { sb } from './db.js';
import { esc } from './ui.js';

const BUCKET = 'photos';

// A small copy of every photo is stored next to the full one, so lists load fast.
export const thumbPath = (p) => p.replace(/\.jpg$/, '_t.jpg');

export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

async function loadImage(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' }); // keeps phone photos upright
  } catch (e) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unsupported')); };
      img.src = url;
    });
  }
}

function shrink(src, maxSide, quality) {
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d').drawImage(src, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

// Uploads one photo (full size up to 1600px, plus a small thumbnail). Returns its storage path.
export async function uploadPhoto(file, folder) {
  let src;
  try { src = await loadImage(file); } catch (e) { throw new Error('unsupported'); }
  const full = await shrink(src, 1600, 0.82);
  const thumb = await shrink(src, 400, 0.75);
  if (!full || !thumb) throw new Error('unsupported');
  const path = `${folder}/${newId()}.jpg`;
  const opts = { contentType: 'image/jpeg', cacheControl: '31536000' };
  const a = await sb.storage.from(BUCKET).upload(path, full, opts);
  if (a.error) throw a.error;
  const b = await sb.storage.from(BUCKET).upload(thumbPath(path), thumb, opts);
  if (b.error) { await sb.storage.from(BUCKET).remove([path]); throw b.error; }
  return path;
}

export async function removePhotos(paths) {
  if (!paths.length) return;
  try { await sb.storage.from(BUCKET).remove(paths.flatMap((p) => [p, thumbPath(p)])); } catch (e) { /* best effort */ }
}

// The storage is private, so photos are shown through short-lived links that we refresh as needed.
const urlCache = new Map();

export async function hydrateImages(root) {
  const imgs = [...root.querySelectorAll('img[data-path]')];
  const need = [...new Set(imgs.map((i) => i.dataset.path))].filter((p) => {
    const c = urlCache.get(p);
    return !c || c.exp < Date.now() + 60000;
  });
  if (need.length) {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(need, 3600);
    if (!error && data) data.forEach((d) => { if (d.signedUrl) urlCache.set(d.path, { url: d.signedUrl, exp: Date.now() + 3600 * 1000 }); });
  }
  imgs.forEach((i) => {
    const c = urlCache.get(i.dataset.path);
    if (c) i.src = c.url; else i.alt = 'Photo unavailable';
  });
}

// Shows a photo full screen. Tap anywhere to close.
export function openViewer(path) {
  const ov = document.createElement('div');
  ov.className = 'viewer';
  ov.innerHTML = `<button class="viewer-x" aria-label="Close">✕</button><img data-path="${esc(path)}" alt="Photo">`;
  ov.addEventListener('click', () => ov.remove());
  document.body.appendChild(ov);
  hydrateImages(ov);
}
