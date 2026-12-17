import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyGesture, Stabilizer, OneEuro } from '../src/input/gestures.js';

/**
 * Build a synthetic right hand, palm facing the camera, fingers pointing up
 * (image y grows downward). `ext` says which fingers are straight.
 */
function hand({ thumb = false, index = false, middle = false, ring = false, pinky = false, thumbUp = false } = {}, rot = 0) {
  const lm = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  const wrist = { x: 0.5, y: 0.8 };
  lm[0] = { ...wrist, z: 0 };
  const knuckleX = [0.44, 0.48, 0.52, 0.56];
  const fingers = [index, middle, ring, pinky];
  const base = [5, 9, 13, 17];
  fingers.forEach((ext, f) => {
    const kx = knuckleX[f];
    const b = base[f];
    lm[b] = { x: kx, y: 0.62, z: 0 };           // mcp
    if (ext) {
      lm[b + 1] = { x: kx, y: 0.55, z: 0 };     // pip
      lm[b + 2] = { x: kx, y: 0.50, z: 0 };     // dip
      lm[b + 3] = { x: kx, y: 0.45, z: 0 };     // tip
    } else {
      lm[b + 1] = { x: kx, y: 0.58, z: 0 };
      lm[b + 2] = { x: kx, y: 0.63, z: 0 };
      lm[b + 3] = { x: kx, y: 0.66, z: 0 };     // curled back toward the palm
    }
  });
  // thumb chain: cmc, mcp, ip, tip
  lm[1] = { x: 0.43, y: 0.76, z: 0 };
  lm[2] = { x: 0.40, y: 0.71, z: 0 };
  if (thumbUp) {
    lm[3] = { x: 0.40, y: 0.62, z: 0 };
    lm[4] = { x: 0.40, y: 0.54, z: 0 };
  } else if (thumb) {
    lm[3] = { x: 0.35, y: 0.67, z: 0 };
    lm[4] = { x: 0.30, y: 0.63, z: 0 };
  } else {
    lm[3] = { x: 0.43, y: 0.68, z: 0 };
    lm[4] = { x: 0.47, y: 0.66, z: 0 };       // tucked across the palm
  }
  if (rot) {
    const c = Math.cos(rot), s = Math.sin(rot);
    for (const p of lm) {
      const dx = p.x - wrist.x, dy = p.y - wrist.y;
      p.x = wrist.x + dx * c - dy * s;
      p.y = wrist.y + dx * s + dy * c;
    }
  }
  return lm;
}

test('open palm', () => {
  assert.equal(classifyGesture(hand({ thumb: true, index: true, middle: true, ring: true, pinky: true })), 'OPEN');
});
test('fist', () => {
  assert.equal(classifyGesture(hand({})), 'FIST');
});
test('point', () => {
  assert.equal(classifyGesture(hand({ index: true })), 'POINT');
});
test('peace', () => {
  assert.equal(classifyGesture(hand({ index: true, middle: true })), 'PEACE');
});
test('thumbs up is reachable (was dead code before)', () => {
  assert.equal(classifyGesture(hand({ thumbUp: true })), 'THUMB_UP');
});
test('gestures survive a 60° and 90° hand rotation', () => {
  for (const rot of [Math.PI / 3, Math.PI / 2, -Math.PI / 2]) {
    assert.equal(classifyGesture(hand({ index: true }, rot)), 'POINT', `rot ${rot}`);
    assert.equal(classifyGesture(hand({ index: true, middle: true }, rot)), 'PEACE', `rot ${rot}`);
    assert.equal(classifyGesture(hand({ thumb: true, index: true, middle: true, ring: true, pinky: true }, rot)), 'OPEN');
    assert.equal(classifyGesture(hand({}, rot)), 'FIST');
  }
});
test('missing landmarks → NONE', () => {
  assert.equal(classifyGesture(null), 'NONE');
  assert.equal(classifyGesture([]), 'NONE');
});

test('stabilizer ignores single-frame flicker', () => {
  const s = new Stabilizer(3, 'OPEN');
  for (const g of ['FIST', 'OPEN', 'FIST', 'OPEN', 'FIST', 'OPEN']) s.push(g);
  assert.equal(s.value, 'OPEN');
  s.push('FIST'); s.push('FIST');
  assert.equal(s.value, 'OPEN');
  assert.equal(s.push('FIST'), true);
  assert.equal(s.value, 'FIST');
});

test('one-euro filter smooths jitter but converges', () => {
  const f = new OneEuro();
  let out = 0;
  for (let i = 0; i < 60; i++) out = f.filter(0.5 + (i % 2 ? 0.01 : -0.01), i / 30);
  assert.ok(Math.abs(out - 0.5) < 0.008, `jitter left: ${out}`);
  for (let i = 60; i < 120; i++) out = f.filter(0.9, i / 30);
  assert.ok(Math.abs(out - 0.9) < 0.01, `did not converge: ${out}`);
});

/* ── Real MediaPipe landmarks extracted from photos (test/fixtures/hands.json) ── */
import { readFileSync } from 'node:fs';
const fixtures = JSON.parse(readFileSync(new URL('./fixtures/hands.json', import.meta.url)));
const real = (name, i = 0) => {
  const f = fixtures[name];
  return [f.hands[i].landmarks.map(([x, y, z]) => ({ x, y, z })), f.width / f.height];
};

test('real photo: thumbs up', () => assert.equal(classifyGesture(...real('thumb_up')), 'THUMB_UP'));
test('real photo: pointing', () => assert.equal(classifyGesture(...real('pointing_up')), 'POINT'));
test('real photo: peace sign', () => assert.equal(classifyGesture(...real('victory')), 'PEACE'));
test('real photo: fist is not mistaken for a pinch', () => {
  // In a real fist the thumb tip rests ~0.19 palm-lengths from the index tip.
  assert.equal(classifyGesture(...real('fist')), 'FIST');
});
test('real photo: two open hands, one upside down', () => {
  assert.equal(classifyGesture(...real('right_hands', 0)), 'OPEN');
  assert.equal(classifyGesture(...real('right_hands', 1)), 'OPEN');
});

test('pinch: thumb and a half-bent index touching', () => {
  const lm = hand({ middle: true, ring: true, pinky: true }); // "OK" sign base
  lm[6] = { x: 0.43, y: 0.55, z: 0 };
  lm[7] = { x: 0.41, y: 0.51, z: 0 };
  lm[8] = { x: 0.39, y: 0.52, z: 0 };
  lm[3] = { x: 0.38, y: 0.62, z: 0 };
  lm[4] = { x: 0.40, y: 0.53, z: 0 };
  assert.equal(classifyGesture(lm), 'PINCH');
});
