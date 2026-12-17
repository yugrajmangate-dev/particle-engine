/**
 * Rotation-invariant hand gesture classification for MediaPipe's 21 hand landmarks.
 *
 * Fingers are judged by distance ratios to the wrist rather than by "tip above
 * knuckle" in image Y, so gestures still read correctly with a tilted or
 * sideways hand. Pure functions, no DOM: unit-tested under node.
 */

export const GESTURES = ['NONE', 'OPEN', 'FIST', 'POINT', 'PEACE', 'THUMB_UP', 'PINCH'];

const WRIST = 0;
const THUMB = { cmc: 1, mcp: 2, ip: 3, tip: 4 };
const FINGERS = [
  { mcp: 5,  pip: 6,  tip: 8 },   // index
  { mcp: 9,  pip: 10, tip: 12 },  // middle
  { mcp: 13, pip: 14, tip: 16 },  // ring
  { mcp: 17, pip: 18, tip: 20 },  // pinky
];

/** Distance in a space where x is scaled by the image aspect ratio. */
function dist(a, b, aspect) {
  const dx = (a.x - b.x) * aspect;
  const dy = a.y - b.y;
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Per-finger extension state.
 * @param {Array<{x:number,y:number,z?:number}>} lm 21 landmarks, normalized image coords
 * @param {number} aspect image width / height
 */
export function fingerStates(lm, aspect = 1) {
  const wrist = lm[WRIST];
  const palm = dist(wrist, lm[9], aspect) || 1e-6;

  // Tip-to-wrist over knuckle-to-wrist. Measured on real photos: curled
  // fingers sit at 0.7–0.9, straight ones at 1.8–2.3.
  const ratios = FINGERS.map(({ mcp, tip }) =>
    dist(wrist, lm[tip], aspect) / (dist(wrist, lm[mcp], aspect) || 1e-6));
  const fingers = FINGERS.map(({ pip, tip }, i) =>
    ratios[i] > 1.45 && dist(wrist, lm[tip], aspect) > dist(wrist, lm[pip], aspect));

  // Thumb: extended when its tip is well away from the index knuckle.
  const thumb = dist(lm[THUMB.tip], lm[5], aspect) / palm > 0.62
    && dist(lm[THUMB.tip], wrist, aspect) > dist(lm[THUMB.ip], wrist, aspect);

  // Thumb tip to index tip, in palm lengths. Real fists measure ~0.19 here
  // too, so a pinch also needs the index finger at least partly open.
  const pinchGap = dist(lm[THUMB.tip], lm[8], aspect) / palm;

  return { thumb, fingers, ratios, palm, pinchGap };
}

/**
 * Classify one hand.
 * @returns {'NONE'|'OPEN'|'FIST'|'POINT'|'PEACE'|'THUMB_UP'|'PINCH'}
 */
export function classifyGesture(lm, aspect = 1) {
  if (!lm || lm.length < 21) return 'NONE';
  const { fingers, ratios, palm, pinchGap } = fingerStates(lm, aspect);
  const [index, middle, ring, pinky] = fingers;
  const n = fingers.filter(Boolean).length;

  // Pinch: thumb and index tips touching while the index is not curled into
  // the palm (which is what separates it from a fist).
  if (pinchGap < 0.3 && ratios[0] > 1.1) return 'PINCH';

  if (n === 0) {
    // Thumbs-up: thumb chain points up in the image (y grows downward) and its
    // tip clears every knuckle. Judged by direction, not length, because a
    // sideways fist foreshortens the thumb.
    const t = lm[THUMB.tip];
    const knuckleTop = Math.min(lm[5].y, lm[9].y, lm[13].y, lm[17].y);
    const up = t.y < lm[THUMB.ip].y
      && lm[THUMB.ip].y < lm[THUMB.mcp].y
      && t.y < knuckleTop - 0.3 * palm
      && dist(t, lm[THUMB.mcp], aspect) > 0.35 * palm;
    return up ? 'THUMB_UP' : 'FIST';
  }
  if (n >= 4) return 'OPEN';
  if (index && !middle && !ring && !pinky) return 'POINT';
  if (index && middle && !ring && !pinky) return 'PEACE';
  return 'NONE';
}

/** Midpoint between thumb tip and index tip: where a pinch "holds". */
export function pinchPoint(lm) {
  return { x: (lm[THUMB.tip].x + lm[8].x) / 2, y: (lm[THUMB.tip].y + lm[8].y) / 2 };
}

/**
 * Debounces a noisy per-frame label: a new value is accepted only after it has
 * been seen on `frames` consecutive updates.
 */
export class Stabilizer {
  constructor(frames = 4, initial = 'NONE') {
    this.frames = frames;
    this.value = initial;
    this._candidate = initial;
    this._count = 0;
  }

  /** @returns {boolean} true when the stable value changed on this push. */
  push(raw) {
    if (raw === this.value) {
      this._candidate = raw;
      this._count = 0;
      return false;
    }
    if (raw === this._candidate) this._count++;
    else { this._candidate = raw; this._count = 1; }

    if (this._count >= this.frames) {
      this.value = raw;
      this._count = 0;
      return true;
    }
    return false;
  }

  reset(value = 'NONE') {
    this.value = value;
    this._candidate = value;
    this._count = 0;
  }
}

/**
 * One Euro filter (Casiez et al. 2012): low jitter when still, low lag when moving.
 */
export class OneEuro {
  constructor({ minCutoff = 1.2, beta = 0.02, dCutoff = 1.0 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.x = null;
    this.dx = 0;
    this.t = null;
  }

  static _alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /** @param {number} value @param {number} t seconds */
  filter(value, t) {
    if (this.x === null || this.t === null || t <= this.t) {
      this.x = value;
      this.t = t;
      return value;
    }
    const dt = Math.min(t - this.t, 0.25);
    this.t = t;
    const dxRaw = (value - this.x) / dt;
    this.dx += OneEuro._alpha(this.dCutoff, dt) * (dxRaw - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro._alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  reset() { this.x = null; this.t = null; this.dx = 0; }
}
