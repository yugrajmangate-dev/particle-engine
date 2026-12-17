/**
 * "Write in particles": rasterize text, then scatter particles over the glyphs.
 * Outline pixels get extra particles and an emphasis flag so letters read crisply.
 */

import { mulberry32 } from './shapes.js';

/**
 * Pure: sample particle targets from an alpha mask.
 * @param {Uint8Array|Uint8ClampedArray} mask alpha per pixel (w*h)
 * @returns {Float32Array|null} count*4 (x, y, z, emphasis), or null for an empty mask
 */
export function sampleMask(mask, w, h, count, { span = 34, maxHeight = 17, depth = 1.1, seed = 99 } = {}) {
  const filled = [];
  const edges = [];
  let minX = w, maxX = 0, minY = h, maxY = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i] <= 127) continue;
      filled.push(i);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1
        || mask[i - 1] <= 127 || mask[i + 1] <= 127 || mask[i - w] <= 127 || mask[i + w] <= 127;
      if (edge) edges.push(i);
    }
  }
  if (!filled.length) return null;

  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const scale = Math.min(span / bw, maxHeight / bh);
  const cx = (minX + maxX + 1) / 2, cy = (minY + maxY + 1) / 2;
  const rand = mulberry32(seed);
  const out = new Float32Array(count * 4);
  for (let k = 0; k < count; k++) {
    const onEdge = edges.length > 0 && rand() < 0.24;
    const src = onEdge ? edges : filled;
    const i = src[Math.floor(rand() * src.length)];
    const x = (i % w) + rand();
    const y = Math.floor(i / w) + rand();
    const o = k * 4;
    out[o] = (x - cx) * scale;
    out[o + 1] = -(y - cy) * scale;
    out[o + 2] = (rand() * 2 - 1) * depth * (onEdge ? 0.35 : 1);
    out[o + 3] = onEdge ? 0.75 : 0;
  }
  return out;
}

/** Split into at most 3 balanced lines. */
export function wrapText(text, maxChars = 14) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let line = '';
  for (const wd of words) {
    if (line && (line + ' ' + wd).length > maxChars) { lines.push(line); line = wd; }
    else line = line ? `${line} ${wd}` : wd;
  }
  if (line) lines.push(line);
  if (lines.length > 3) return [...lines.slice(0, 2), lines.slice(2).join(' ')];
  return lines;
}

/** Browser: render text to an alpha mask. */
export async function rasterizeText(text, font = 'Inter, system-ui, sans-serif') {
  const lines = wrapText(text);
  if (!lines.length) return null;
  try { await document.fonts?.load(`700 120px ${font.split(',')[0]}`); } catch { /* fall back to system font */ }

  const W = 1200;
  const H = 420 * lines.length;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  ctx.font = `700 100px ${font}`;
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width), 1);
  const size = Math.min(300, (100 * W * 0.92) / widest);
  ctx.font = `700 ${size}px ${font}`;
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lh = size * 1.1;
  const top = H / 2 - (lh * (lines.length - 1)) / 2;
  lines.forEach((l, i) => ctx.fillText(l, W / 2, top + i * lh));

  const { data } = ctx.getImageData(0, 0, W, H);
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4 + 3];
  return { mask, w: W, h: H };
}
