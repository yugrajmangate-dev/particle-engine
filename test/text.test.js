import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleMask, wrapText } from '../src/sim/textShape.js';

test('sampleMask: fills the glyph, centers it, flags outlines', () => {
  // a 40x20 mask with a filled 20x10 block in the middle
  const w = 40, h = 20, mask = new Uint8Array(w * h);
  for (let y = 5; y < 15; y++) for (let x = 10; x < 30; x++) mask[y * w + x] = 255;
  const n = 5000;
  const out = sampleMask(mask, w, h, n, { span: 20, maxHeight: 20 });
  let edges = 0, sx = 0, sy = 0;
  for (let i = 0; i < n; i++) {
    const [x, y, , e] = out.subarray(i * 4, i * 4 + 4);
    assert.ok(Math.abs(x) <= 10.01 && Math.abs(y) <= 5.01, `out of glyph: ${x},${y}`);
    sx += x; sy += y;
    if (e > 0) edges++;
  }
  assert.ok(Math.abs(sx / n) < 0.3 && Math.abs(sy / n) < 0.3, 'not centered');
  assert.ok(edges > n * 0.15 && edges < n * 0.35, `edge share ${edges / n}`);
});

test('sampleMask: empty mask → null', () => {
  assert.equal(sampleMask(new Uint8Array(100), 10, 10, 10), null);
});

test('wrapText: balanced lines, max three', () => {
  assert.deepEqual(wrapText('hello'), ['hello']);
  assert.deepEqual(wrapText('happy birthday sam'), ['happy birthday', 'sam']);
  assert.equal(wrapText('one two three four five six seven eight nine ten eleven twelve').length, 3);
  assert.deepEqual(wrapText('   '), []);
});
