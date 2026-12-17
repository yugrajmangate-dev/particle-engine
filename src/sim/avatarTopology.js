/**
 * Mirror-mode topology: binds every particle to a fixed spot on your face mesh
 * or hands, so the GPU can rebuild you from live landmarks each frame.
 *
 * Each particle gets two RGBA records:
 *   bindA = (landmark a, landmark b, landmark c, pool)   pool: 0 face, 1/2 hand slots
 *   bindB = (u, v, jitter, emphasis)
 * and the shader places it at  a + u·(b − a) + v·(c − a)  (+ jitter).
 * Edges are stored as degenerate triangles (c = b, v = 0). Irises use the
 * same formula with signed weights (u = r·cos θ, v = r·sin θ around the iris
 * center), which draws a true circle from MediaPipe's four iris points.
 *
 * Pure and deterministic, so it is unit-tested under node.
 */

import { mulberry32 } from './shapes.js';

export const FACE_POINTS = 478;               // 468 mesh + 10 iris
export const HAND_POINTS = 21;
export const HAND_OFFSET = [FACE_POINTS, FACE_POINTS + HAND_POINTS];
export const LANDMARK_TEXELS = FACE_POINTS + 2 * HAND_POINTS; // 520

/** Share of particles per role. */
export const POOLS = { faceSurface: 0.55, faceContour: 0.125, iris: 0.025, hand: 0.15 };

/** Palm surface triangles (MediaPipe hand indices). */
export const PALM_TRIS = [
  [0, 1, 5], [0, 5, 9], [0, 9, 13], [0, 13, 17], [1, 2, 5],
];
const TIPS = new Set([4, 8, 12, 16, 20]);

/**
 * MediaPipe ships the face tesselation as an edge list. Recover the triangles
 * as 3-cliques of the edge graph.
 * @param {Array<{start:number,end:number}>} edges
 * @returns {Uint16Array} flat triangle indices
 */
export function faceTrianglesFromEdges(edges) {
  const adj = new Map();
  const link = (a, b) => {
    if (!adj.has(a)) adj.set(a, new Set());
    adj.get(a).add(b);
  };
  for (const { start, end } of edges) { link(start, end); link(end, start); }
  const out = [];
  for (const [a, na] of adj) {
    for (const b of na) {
      if (b <= a) continue;
      const nb = adj.get(b);
      for (const c of na) if (c > b && nb.has(c)) out.push(a, b, c);
    }
  }
  return Uint16Array.from(out);
}

/** Build a cumulative distribution and sample it with binary search. */
function makeSampler(weights, rand) {
  const cdf = new Float64Array(weights.length);
  let acc = 0;
  for (let i = 0; i < weights.length; i++) { acc += Math.max(weights[i], 0); cdf[i] = acc; }
  return () => {
    const r = rand() * acc;
    let lo = 0, hi = cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < r) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
}

function triArea(p, a, b, c) {
  const ux = p[b][0] - p[a][0], uy = p[b][1] - p[a][1], uz = p[b][2] - p[a][2];
  const vx = p[c][0] - p[a][0], vy = p[c][1] - p[a][1], vz = p[c][2] - p[a][2];
  const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
  return 0.5 * Math.hypot(cx, cy, cz);
}

function edgeLen(p, a, b) {
  return Math.hypot(p[b][0] - p[a][0], p[b][1] - p[a][1], p[b][2] - p[a][2]);
}

/**
 * @param {number} count particles
 * @param {{ faceTris: Uint16Array, contours: Array<[number,number,number?]>,
 *   irises?: Array<[number,number,number]>, handBones: Array<[number,number]> }} topo
 *   contours entries are [a, b, weightBoost?]; irises are [center, right point, top point]
 * @param {Array<[number,number,number]>|null} faceSample landmark positions used to
 *   weight triangles by area (any consistent units); null → equal weights
 * @param {number} [seed]
 */
export function buildAvatarBindings(count, topo, faceSample = null, seed = 4242) {
  const rand = mulberry32(seed);
  const bindA = new Float32Array(count * 4);
  const bindB = new Float32Array(count * 4);

  const irises = topo.irises ?? [];
  const nSurface = Math.round(count * POOLS.faceSurface);
  const nIris = irises.length ? Math.round(count * POOLS.iris) : 0;
  const nContour = Math.round(count * (POOLS.faceContour + POOLS.iris)) - nIris;
  const nHand = Math.round(count * POOLS.hand);

  const put = (i, a, b, c, pool, u, v, jitter, emph) => {
    const o = i * 4;
    bindA[o] = a; bindA[o + 1] = b; bindA[o + 2] = c; bindA[o + 3] = pool;
    bindB[o] = u; bindB[o + 1] = v; bindB[o + 2] = jitter; bindB[o + 3] = emph;
  };
  const bary = () => {
    const r1 = Math.sqrt(rand()), r2 = rand();
    return [r1 * (1 - r2), r1 * r2];
  };

  let i = 0;

  // Face surface, area-weighted when we have a real face to measure.
  const tris = topo.faceTris;
  const nTris = tris.length / 3;
  const triW = new Float64Array(nTris);
  for (let t = 0; t < nTris; t++) {
    triW[t] = faceSample ? triArea(faceSample, tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]) + 1e-9 : 1;
  }
  const pickTri = makeSampler(triW, rand);
  for (let k = 0; k < nSurface; k++, i++) {
    const t = pickTri();
    const [u, v] = bary();
    put(i, tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2], 0, u, v, 0.05, 0);
  }

  // Feature contours (eyes, irises, brows, lips, jaw line): bright edges.
  const cw = topo.contours.map(([a, b, boost = 1]) =>
    (faceSample ? edgeLen(faceSample, a, b) : 1) * boost + 1e-9);
  const pickEdge = makeSampler(cw, rand);
  for (let k = 0; k < nContour; k++, i++) {
    const [a, b] = topo.contours[pickEdge()];
    put(i, a, b, b, 0, rand(), 0, 0.06, 1);
  }

  // Irises: a bright rim and a softly filled pupil disc.
  for (let k = 0; k < nIris; k++, i++) {
    const [c, b, d] = irises[k % irises.length];
    const th = rand() * Math.PI * 2;
    const rim = rand() < 0.6;
    const r = rim ? 1 : Math.sqrt(rand()) * 0.85;
    put(i, c, b, d, 0, r * Math.cos(th), r * Math.sin(th), 0.02, rim ? 1.2 : 0.45);
  }

  // Hands: 35% palm surface, 65% along bones; fingertips glow.
  for (let h = 0; h < 2; h++) {
    const off = HAND_OFFSET[h];
    const n = h === 0 ? nHand : count - i;
    for (let k = 0; k < n; k++, i++) {
      if (rand() < 0.35) {
        const [a, b, c] = PALM_TRIS[Math.floor(rand() * PALM_TRIS.length)];
        const [u, v] = bary();
        put(i, off + a, off + b, off + c, 1 + h, u, v, 0.15, 0.1);
      } else {
        const [a, b] = topo.handBones[Math.floor(rand() * topo.handBones.length)];
        const t = rand();
        const tipGlow = TIPS.has(b) ? 0.9 * t ** 4 : 0;
        put(i, off + a, off + b, off + b, 1 + h, t, 0, 0.3, 0.15 + tipGlow);
      }
    }
  }
  return { bindA, bindB };
}
