/**
 * Central configuration: quality tiers, shapes, palettes and physics tuning.
 */

/** Simulation texture edge length per tier; particle count = size². */
export const QUALITY_TIERS = {
  low:   { size: 192, label: 'LOW' },    //  36,864
  med:   { size: 320, label: 'MED' },    // 102,400
  high:  { size: 448, label: 'HIGH' },   // 200,704
  ultra: { size: 640, label: 'ULTRA' },  // 409,600
};

/** Pick a tier from ?q=… or from coarse device heuristics. */
export function pickQuality() {
  const q = new URLSearchParams(location.search).get('q');
  if (q && QUALITY_TIERS[q]) return q;

  const coarse = matchMedia('(pointer: coarse)').matches;
  const cores = navigator.hardwareConcurrency || 4;
  if (coarse || cores <= 4) return 'low';
  if (cores <= 8) return 'med';
  return 'high';
}

/**
 * Shapes, in keyboard order (1–8). Each has a three-tone palette:
 * a/b are mixed per particle, hot is blended in with speed.
 */
export const SHAPES = [
  { id: 'SPHERE', label: 'Sphere', palette: { a: '#00e5ff', b: '#3d5afe', hot: '#e0fbff' } },
  { id: 'CUBE',   label: 'Cube',   palette: { a: '#18ffff', b: '#00b0ff', hot: '#ffffff' } },
  { id: 'TORUS',  label: 'Torus',  palette: { a: '#ff4081', b: '#7c4dff', hot: '#ffe0f0' } },
  { id: 'DNA',    label: 'Helix',  palette: { a: '#b388ff', b: '#00e676', hot: '#f3e5ff' } },
  { id: 'PLANET', label: 'Planet', palette: { a: '#ffb300', b: '#ff6d00', hot: '#fff8e1' } },
  { id: 'GALAXY', label: 'Galaxy', palette: { a: '#ff80ab', b: '#536dfe', hot: '#fff3e0' } },
  { id: 'WAVE',   label: 'Wave',   palette: { a: '#1de9b6', b: '#2979ff', hot: '#e0fff7' } },
  { id: 'KNOT',   label: 'Knot',   palette: { a: '#ff1744', b: '#ffea00', hot: '#fffde7' } },
];

export const PHYSICS = {
  spring: 6.0,          // pull toward the shape target
  damping: 0.95,        // velocity retained per 1/60 s (slightly underdamped: morphs swirl, then settle)
  turbulence: 0.55,     // ABC-flow strength
  maxDt: 1 / 30,
  burstStrength: 55,
  autoRotate: 0.12,     // rad/s
};

export const RENDER = {
  pointSize: 0.11,      // world units
  aperture: 0.16,       // depth-of-field blur, px per world unit of defocus (at 1x DPR)
  trails: 0.86,         // motion-trail persistence at full strength
  bloom: { strength: 0.55, radius: 0.45, threshold: 0.06 },
  cameraZ: 42,
  fov: 60,
};

/** Modes beyond the eight shapes. */
export const SPECIAL = {
  AVATAR: { id: 'AVATAR', label: 'You', palette: { a: '#64ffda', b: '#40c4ff', hot: '#ffffff' } },
  TEXT:   { id: 'TEXT',   label: 'Text', palette: { a: '#ff80ab', b: '#82b1ff', hot: '#ffffff' } },
};

/** Idle time before shapes start cycling on their own, and the cycle period. */
export const IDLE = { startAfter: 12, cycleEvery: 7 };
