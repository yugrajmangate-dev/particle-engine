/**
 * GPU particle simulation (GPGPU ping-pong textures).
 *
 * Position and velocity live in float textures; every frame two fragment
 * shaders integrate springs toward the current shape, a divergence-free flow
 * field, and up to three interactive force emitters (hands / pointer).
 * The CPU only uploads a handful of uniforms per frame.
 */

import * as THREE from 'three';
import { GPUComputationRenderer } from 'three/examples/jsm/misc/GPUComputationRenderer.js';
import { generateShape, mulberry32 } from './shapes.js';
import { PHYSICS } from '../config.js';

export const MAX_EMITTERS = 3;
export const EMITTER = { OFF: 0, REPEL: 1, ATTRACT: 2, VORTEX: 3 };

const velocityShader = /* glsl */ `
  uniform sampler2D uTarget;
  uniform mat3  uTargetMat;
  uniform float uTargetScale;
  uniform float uTime;
  uniform float uDt;
  uniform float uSpring;
  uniform float uSpringMul;
  uniform float uDamping;
  uniform float uTurb;
  uniform float uWave;
  uniform float uBurst;
  uniform vec3  uBurstCenter;
  uniform vec4  uEmit[${MAX_EMITTERS}];     // xyz position, w strength (0 = off)
  uniform vec4  uEmitCfg[${MAX_EMITTERS}];  // x type, y radius

  // Music: a 64-band spectrum ripples across the shape, bass at the bottom.
  uniform sampler2D uSpectrum;
  uniform float uAudio;

  // Mirror mode: particles bound to live face / hand landmarks.
  uniform float uAvatar;          // 0..1 mode blend
  uniform sampler2D uBindA;       // landmark a, b, c, pool
  uniform sampler2D uBindB;       // u, v, jitter, emphasis
  uniform sampler2D uLandmarks;   // world-space landmarks (texel per point)
  uniform vec3  uPoolOn;          // presence: face, hand 0, hand 1
  uniform vec3  uFaceCenter;
  uniform float uFaceRadius;
  uniform mat3  uAvatarMat;       // user rotation (grab), about the face center

  // Arnold–Beltrami–Childress flow: cheap and divergence-free, so particles
  // drift like smoke instead of bunching up.
  vec3 abc(vec3 p) {
    return vec3(sin(p.z) + 0.6 * cos(p.y),
                0.8 * sin(p.x) + cos(p.z),
                0.6 * sin(p.y) + 0.8 * cos(p.x));
  }
  vec3 flow(vec3 p, float t) {
    vec3 q = p * 0.16 + vec3(t * 0.13, t * 0.11, t * 0.07);
    return abc(q) + 0.5 * abc(q * 2.3 + 1.7);
  }
  vec3 hash3(vec2 p) {
    vec3 q = vec3(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)), dot(p, vec2(419.2, 371.9)));
    return fract(sin(q) * 43758.5453);
  }
  vec3 landmark(float i) {
    return texelFetch(uLandmarks, ivec2(int(i + 0.5), 0), 0).xyz;
  }

  void main() {
    vec2 uv  = gl_FragCoord.xy / resolution.xy;
    vec4 P   = texture2D(texturePosition, uv);
    vec3 pos = P.xyz;
    vec3 vel = texture2D(textureVelocity, uv).xyz;
    float seed = P.w;

    vec4 T = texture2D(uTarget, uv);
    vec3 local = T.xyz;
    float emph = T.w;

    if (uAudio > 0.001) {
      float h = clamp(0.5 + local.y / 30.0, 0.0, 1.0);
      float s = texture2D(uSpectrum, vec2(0.02 + h * 0.96, 0.5)).r;
      vec3 dir = dot(local, local) > 1e-4 ? normalize(local) : vec3(0.0, 1.0, 0.0);
      local += dir * s * uAudio * 3.2;
      emph = max(emph, s * uAudio * 0.6);
    }
    if (uWave > 0.001) {
      local.y += uWave * (
        sin(local.x * 0.32 + uTime * 1.6) * 1.8 +
        cos(local.z * 0.27 - uTime * 1.1) * 1.6 +
        sin(length(local.xz) * 0.45 - uTime * 2.2) * 1.2);
    }
    vec3 target = uTargetMat * (local * uTargetScale);

    // Mirror mode
    float hold = 0.0;   // how strongly this particle is held by a landmark
    if (uAvatar > 0.001) {
      vec4 A = texture2D(uBindA, uv);
      vec4 B = texture2D(uBindB, uv);
      vec3 pa = landmark(A.x);
      vec3 av = pa + B.x * (landmark(A.y) - pa) + B.y * (landmark(A.z) - pa)
              + (hash3(uv * 91.7) * 2.0 - 1.0) * B.z;
      float pool = A.w;
      float on = pool < 0.5 ? uPoolOn.x : (pool < 1.5 ? uPoolOn.y : uPoolOn.z);
      // Hand particles with no hand in view wait above the head as a halo: a
      // thin, head-wide ring. Angle, radius and speed come from independent
      // hashes (deriving them all from one seed lines particles up into
      // streaks). Perspective flattens a ring that sits above the eye line,
      // so it needs ~38° of tilt (near side down) to read as an ellipse.
      vec3 hh = hash3(uv * 37.3 + 11.1);
      float ang = hh.x * 6.2831853 + uTime * (0.35 + 0.2 * hh.y);
      float rr = uFaceRadius * 0.66 * (1.0 + 0.08 * (hh.z * 2.0 - 1.0));
      vec3 ring = vec3(cos(ang) * rr, (hh.y - 0.5) * uFaceRadius * 0.05, sin(ang) * rr);
      ring.yz = mat2(0.79, 0.62, -0.62, 0.79) * ring.yz;
      float bob = sin(uTime * 1.1) * uFaceRadius * 0.025;
      vec3 halo = uFaceCenter + vec3(0.0, uFaceRadius * 1.3 + bob, 0.0) + ring;
      vec3 avT = pool < 0.5 ? av : mix(halo, av, on);
      float w = uAvatar * (pool < 0.5 ? on : max(on, uPoolOn.x));
      avT = uAvatarMat * (avT - uFaceCenter) + uFaceCenter;
      target = mix(target, avT, w);
      // Halo particles (hands out of view) are dimmed so the face stays the subject.
      float waiting = pool < 0.5 ? 0.0 : 1.0 - on;
      emph = mix(emph, B.w * on - 0.6 * waiting, w);
      // A shatter (or a black hole) drops uSpringMul: let go of the face so
      // the burst can actually fling particles, then re-grip as it recovers.
      hold = w * smoothstep(0.15, 0.7, uSpringMul);
    }

    // Spring toward the target; per-particle stiffness staggers the morph.
    // Mirror mode tracks a moving face, so it holds tighter and damps harder.
    float k = uSpring * uSpringMul * (0.45 + 1.1 * seed) * (1.0 + 3.0 * hold);
    vec3 acc = (target - pos) * k;
    acc += flow(pos, uTime + seed * 4.0) * uTurb * (1.0 - 0.8 * hold);

    for (int i = 0; i < ${MAX_EMITTERS}; i++) {
      float s = uEmit[i].w;
      if (s <= 0.0) continue;
      vec3  d    = pos - uEmit[i].xyz;
      float r    = uEmitCfg[i].y;
      float dist = length(d) + 1e-3;
      vec3  dir  = d / dist;
      float type = uEmitCfg[i].x;

      if (type < 1.5) {
        // Repel: smooth gaussian shove, particles part around the hand.
        acc += dir * exp(-(dist * dist) / (r * r)) * s * 90.0;
      } else if (type < 2.5) {
        // Attract: softened gravity well.
        acc -= dir * s * 80.0 / (1.0 + dist * dist / (r * r));
      } else {
        // Vortex / black hole: long-range pull plus swirl around the view axis,
        // with a repulsive core so matter orbits instead of collapsing to a point.
        float f = 1.0 / (1.0 + dist * 0.12);
        vec3 swirl = cross(vec3(0.0, 0.0, 1.0), dir) + 0.35 * cross(vec3(0.0, 1.0, 0.0), dir);
        acc += (-dir * 60.0 + swirl * 85.0) * f * s;
        acc += dir * s * 140.0 * exp(-(dist * dist) / (r * r * 0.25));
      }
    }

    vec3 fromCenter = pos - uBurstCenter;
    vec3 bdir = dot(fromCenter, fromCenter) > 1e-6 ? normalize(fromCenter) : vec3(0.0, 1.0, 0.0);
    // Per-particle scatter, so a burst shatters instead of just inflating.
    bdir += (hash3(uv * 13.7) * 2.0 - 1.0) * 0.7;
    bdir *= inversesqrt(max(dot(bdir, bdir), 1e-4));
    acc += bdir * uBurst * (0.35 + seed);

    vel += acc * uDt;
    vel *= pow(mix(uDamping, 0.86, hold), uDt * 60.0);
    float sp = length(vel);
    if (sp > 90.0) vel *= 90.0 / sp;

    // w carries emphasis to the renderer (bright outlines, fingertips, beats).
    gl_FragColor = vec4(vel, emph);
  }
`;

const positionShader = /* glsl */ `
  uniform float uDt;
  void main() {
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 P  = texture2D(texturePosition, uv);
    vec3 v  = texture2D(textureVelocity, uv).xyz;
    gl_FragColor = vec4(P.xyz + v * uDt, P.w);
  }
`;

export class ParticleSim {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {number} size texture edge; particle count = size²
   */
  constructor(renderer, size) {
    this.size = size;
    this.count = size * size;
    this.renderer = renderer;
    this._targets = new Map();

    const gpu = new GPUComputationRenderer(size, size, renderer);
    // Full float render targets are not renderable everywhere (older iOS).
    if (!renderer.extensions.has('EXT_color_buffer_float')) gpu.setDataType(THREE.HalfFloatType);
    this.gpu = gpu;

    const pos0 = gpu.createTexture();
    const vel0 = gpu.createTexture();
    this._seedInitial(pos0.image.data);

    this.posVar = gpu.addVariable('texturePosition', positionShader, pos0);
    this.velVar = gpu.addVariable('textureVelocity', velocityShader, vel0);
    gpu.setVariableDependencies(this.posVar, [this.posVar, this.velVar]);
    gpu.setVariableDependencies(this.velVar, [this.posVar, this.velVar]);

    this.posVar.material.uniforms.uDt = { value: 0 };
    const emit = Array.from({ length: MAX_EMITTERS }, () => new THREE.Vector4());
    const emitCfg = Array.from({ length: MAX_EMITTERS }, () => new THREE.Vector4());
    this.uniforms = this.velVar.material.uniforms;
    Object.assign(this.uniforms, {
      uTarget:      { value: null },
      uTargetMat:   { value: new THREE.Matrix3() },
      uTargetScale: { value: 1 },
      uTime:        { value: 0 },
      uDt:          { value: 0 },
      uSpring:      { value: PHYSICS.spring },
      uSpringMul:   { value: 1 },
      uDamping:     { value: PHYSICS.damping },
      uTurb:        { value: PHYSICS.turbulence },
      uWave:        { value: 0 },
      uBurst:       { value: 0 },
      uBurstCenter: { value: new THREE.Vector3() },
      uEmit:        { value: emit },
      uEmitCfg:     { value: emitCfg },
      uSpectrum:    { value: null },
      uAudio:       { value: 0 },
      uAvatar:      { value: 0 },
      uBindA:       { value: null },
      uBindB:       { value: null },
      uLandmarks:   { value: null },
      uPoolOn:      { value: new THREE.Vector3() },
      uFaceCenter:  { value: new THREE.Vector3() },
      uFaceRadius:  { value: 8 },
      uAvatarMat:   { value: new THREE.Matrix3() },
    });

    const err = gpu.init();
    if (err) throw new Error(`GPU simulation unavailable: ${err}`);
  }

  /** Start as a wide nebula so the first shape assembles out of chaos. */
  _seedInitial(data) {
    const rand = mulberry32(7);
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      const r = 25 + rand() * 40;
      const th = rand() * Math.PI * 2;
      const ph = Math.acos(2 * rand() - 1);
      data[o]     = r * Math.sin(ph) * Math.cos(th);
      data[o + 1] = r * Math.cos(ph) * 0.6;
      data[o + 2] = r * Math.sin(ph) * Math.sin(th);
      data[o + 3] = rand(); // per-particle seed, preserved by the sim
    }
  }

  /** Lazily build and cache a shape's target texture. */
  _targetTexture(id) {
    let tex = this._targets.get(id);
    if (!tex) {
      const data = generateShape(id, this.count);
      tex = new THREE.DataTexture(data, this.size, this.size, THREE.RGBAFormat, THREE.FloatType);
      tex.needsUpdate = true;
      this._targets.set(id, tex);
    }
    return tex;
  }

  setShape(id) {
    this.uniforms.uTarget.value = this._targetTexture(id);
  }

  /**
   * Use caller-supplied targets (e.g. text). Keeps the last few cached.
   * @param {string} key cache key
   * @param {Float32Array} data count * 4
   */
  setCustomShape(key, data) {
    let tex = this._targets.get(key);
    if (!tex) {
      tex = new THREE.DataTexture(data, this.size, this.size, THREE.RGBAFormat, THREE.FloatType);
      tex.needsUpdate = true;
      this._targets.set(key, tex);
      this._custom = (this._custom || []).filter((k) => k !== key).concat(key);
      while (this._custom.length > 4) {
        const old = this._custom.shift();
        if (this._targets.get(old) !== this.uniforms.uTarget.value) {
          this._targets.get(old)?.dispose();
          this._targets.delete(old);
        }
      }
    }
    this.uniforms.uTarget.value = tex;
  }

  hasShape(key) { return this._targets.has(key); }

  /** Pre-build target textures for every shape in idle frames. */
  warm(ids) {
    const queue = [...ids];
    const step = () => {
      const id = queue.shift();
      if (!id) return;
      this._targetTexture(id);
      (window.requestIdleCallback || setTimeout)(step);
    };
    step();
  }

  /**
   * @param {number} i emitter slot
   * @param {THREE.Vector3|null} pos world position, or null to switch off
   * @param {number} type EMITTER.*
   * @param {number} strength 0..1+
   * @param {number} radius world units
   */
  setEmitter(i, pos, type = EMITTER.OFF, strength = 0, radius = 4) {
    const e = this.uniforms.uEmit.value[i];
    const c = this.uniforms.uEmitCfg.value[i];
    if (!pos || type === EMITTER.OFF || strength <= 0) { e.w = 0; return; }
    e.set(pos.x, pos.y, pos.z, strength);
    c.set(type, radius, 0, 0);
  }

  step(dt, time) {
    this.uniforms.uDt.value = dt;
    this.uniforms.uTime.value = time;
    this.posVar.material.uniforms.uDt.value = dt;
    this.gpu.compute();
  }

  get positionTexture() { return this.gpu.getCurrentRenderTarget(this.posVar).texture; }
  get velocityTexture() { return this.gpu.getCurrentRenderTarget(this.velVar).texture; }

  dispose() {
    this.gpu.dispose();
    for (const t of this._targets.values()) t.dispose();
    this._targets.clear();
  }
}
