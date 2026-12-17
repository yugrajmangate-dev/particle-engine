/**
 * Shape target generators. Each returns a Float32Array of `count * 4`
 * (x, y, z, emphasis) in shape-local space, roughly within a radius of 16 units.
 * Emphasis (0..1) brightens structural points: edges, rungs, cores.
 * Pure and deterministic (seeded), so they can be tested under node.
 */

const TAU = Math.PI * 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Small, fast seeded PRNG. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal sample via Box–Muller. */
function gauss(rand) {
  const u = Math.max(rand(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * rand());
}

/** Point i of n on a Fibonacci sphere of radius r. */
function fib(i, n, r, out) {
  const y = 1 - (2 * (i + 0.5)) / n;
  const rad = Math.sqrt(1 - y * y);
  const th = GOLDEN * i;
  out[0] = Math.cos(th) * rad * r;
  out[1] = y * r;
  out[2] = Math.sin(th) * rad * r;
}

const generators = {
  SPHERE(count, rand, buf) {
    const p = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      // 88% crisp shell, 12% soft inner volume for depth
      if (i % 25 < 22) {
        fib(i, count, 14, p);
        buf.set(p, i * 4);
      } else {
        fib(i, count, 14 * Math.cbrt(rand()) * 0.85, p);
        buf.set(p, i * 4);
      }
    }
  },

  CUBE(count, rand, buf) {
    const h = 9.5;
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      const face = i % 6;
      const axis = face >> 1;
      const sign = face & 1 ? 1 : -1;
      const u = (rand() * 2 - 1) * h;
      const v = (rand() * 2 - 1) * h;
      const c = [0, 0, 0];
      c[axis] = sign * h;
      c[(axis + 1) % 3] = u;
      c[(axis + 2) % 3] = v;
      // pull ~15% of points onto edges so the silhouette reads crisply
      let emph = 0;
      if (rand() < 0.15) {
        const k = (axis + 1 + (rand() < 0.5 ? 0 : 1)) % 3;
        c[k] = Math.sign(c[k] || 1) * h;
        emph = 0.7;
      }
      buf[o] = c[0]; buf[o + 1] = c[1]; buf[o + 2] = c[2]; buf[o + 3] = emph;
    }
  },

  TORUS(count, rand, buf) {
    const R = 10, r = 3.6;
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      const u = TAU * rand();
      // area-uniform sampling: reject by local circumference
      let v;
      do { v = TAU * rand(); } while (rand() > (R + r * Math.cos(v)) / (R + r));
      buf[o]     = (R + r * Math.cos(v)) * Math.cos(u);
      buf[o + 1] = r * Math.sin(v);
      buf[o + 2] = (R + r * Math.cos(v)) * Math.sin(u);
    }
  },

  DNA(count, rand, buf) {
    const radius = 5.5, length = 34, turns = 3.2;
    const rungs = 26;
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      const kind = rand();
      if (kind < 0.72) {
        // backbone strands with a thin tube of jitter
        const t = rand();
        const a = t * turns * TAU + (i & 1 ? Math.PI : 0);
        const y = (t - 0.5) * length;
        buf[o]     = Math.cos(a) * radius + gauss(rand) * 0.35;
        buf[o + 1] = y + gauss(rand) * 0.35;
        buf[o + 2] = Math.sin(a) * radius + gauss(rand) * 0.35;
      } else {
        // base-pair rungs joining the strands
        const k = Math.floor(rand() * rungs);
        const t = (k + 0.5) / rungs;
        const a = t * turns * TAU;
        const s = rand() * 2 - 1;
        buf[o]     = Math.cos(a) * radius * s + gauss(rand) * 0.12;
        buf[o + 1] = (t - 0.5) * length + gauss(rand) * 0.12;
        buf[o + 2] = Math.sin(a) * radius * s + gauss(rand) * 0.12;
        buf[o + 3] = 0.6;
      }
    }
  },

  PLANET(count, rand, buf) {
    const core = Math.floor(count * 0.6);
    const p = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      if (i < core) {
        fib(i, core, 7.5, p);
        buf[o] = p[0]; buf[o + 1] = p[1]; buf[o + 2] = p[2];
      } else {
        // banded ring with a Cassini-like gap
        let r;
        do { r = 10.5 + rand() * 7; } while (r > 13.6 && r < 14.3 && rand() < 0.9);
        const a = TAU * rand();
        const tilt = 0.42;
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        const y = gauss(rand) * 0.08;
        buf[o]     = x;
        buf[o + 1] = y * Math.cos(tilt) - z * Math.sin(tilt);
        buf[o + 2] = y * Math.sin(tilt) + z * Math.cos(tilt);
      }
    }
  },

  GALAXY(count, rand, buf) {
    const arms = 3;
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      if (rand() < 0.18) {
        // central bulge
        const r = Math.abs(gauss(rand)) * 2.2;
        const th = TAU * rand(), ph = Math.acos(2 * rand() - 1);
        buf[o]     = r * Math.sin(ph) * Math.cos(th);
        buf[o + 1] = r * Math.cos(ph) * 0.6;
        buf[o + 2] = r * Math.sin(ph) * Math.sin(th);
        buf[o + 3] = 0.5;
        continue;
      }
      // logarithmic spiral arms; scatter grows with radius
      const d = Math.pow(rand(), 0.7) * 14 + 1;
      const arm = i % arms;
      const a = (arm / arms) * TAU + Math.log(d) * 2.1;
      const scatter = 0.35 + d * 0.09;
      buf[o]     = Math.cos(a) * d + gauss(rand) * scatter;
      buf[o + 1] = gauss(rand) * (0.25 + 0.6 / d);
      buf[o + 2] = Math.sin(a) * d + gauss(rand) * scatter;
    }
  },

  WAVE(count, rand, buf) {
    // flat grid; the simulation animates its height
    const n = Math.ceil(Math.sqrt(count));
    const span = 34;
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      const gx = (i % n) / (n - 1);
      const gz = Math.floor(i / n) / (n - 1);
      buf[o]     = (gx - 0.5) * span + (rand() - 0.5) * 0.05;
      buf[o + 1] = 0;
      buf[o + 2] = (gz - 0.5) * span + (rand() - 0.5) * 0.05;
    }
  },

  KNOT(count, rand, buf) {
    // (2,3) torus knot swept by a tube
    const p = 2, q = 3, R = 8, tube = 1.6;
    const pt = (t) => {
      const r = R + 3.2 * Math.cos(q * t);
      return [r * Math.cos(p * t), 3.2 * Math.sin(q * t) * 1.4, r * Math.sin(p * t)];
    };
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      const t = TAU * rand();
      const c = pt(t);
      const n = pt(t + 0.001);
      // build a frame around the tangent
      let tx = n[0] - c[0], ty = n[1] - c[1], tz = n[2] - c[2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      // normal = tangent × up, binormal = tangent × normal
      let nx = ty * 0 - tz * 1, ny = tz * 0 - tx * 0, nz = tx * 1 - ty * 0;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
      const a = TAU * rand();
      const rr = tube * Math.sqrt(0.75 + 0.25 * rand());
      buf[o]     = c[0] + (nx * Math.cos(a) + bx * Math.sin(a)) * rr;
      buf[o + 1] = c[1] + (ny * Math.cos(a) + by * Math.sin(a)) * rr;
      buf[o + 2] = c[2] + (nz * Math.cos(a) + bz * Math.sin(a)) * rr;
    }
  },
};

export const SHAPE_IDS = Object.keys(generators);

/**
 * @param {string} id one of SHAPE_IDS
 * @param {number} count
 * @param {number} [seed]
 * @returns {Float32Array} count * 4
 */
export function generateShape(id, count, seed = 1337) {
  const gen = generators[id];
  if (!gen) throw new Error(`Unknown shape: ${id}`);
  const buf = new Float32Array(count * 4);
  gen(count, mulberry32(seed), buf);

  // Shuffle point order with a per-shape permutation, so neighbours in one
  // shape land far apart in the next: morphs swirl instead of sliding.
  let h = seed ^ 0x9e3779b9;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  const rand = mulberry32(h);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    for (let k = 0; k < 4; k++) {
      const a = i * 4 + k, b = j * 4 + k;
      const t = buf[a]; buf[a] = buf[b]; buf[b] = t;
    }
  }
  return buf;
}
