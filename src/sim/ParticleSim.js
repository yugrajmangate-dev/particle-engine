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
  uniform vec4  uEmit[${MAX_EMITTERS}];     // xyz position, w strength (0 = off)
  uniform vec4  uEmitCfg[${MAX_EMITTERS}];  // x type, y radius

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

  void main() {
    vec2 uv  = gl_FragCoord.xy / resolution.xy;
    vec4 P   = texture2D(texturePosition, uv);
    vec3 pos = P.xyz;
    vec3 vel = texture2D(textureVelocity, uv).xyz;
    float seed = P.w;

    vec3 local = texture2D(uTarget, uv).xyz;
    if (uWave > 0.001) {
      local.y += uWave * (
        sin(local.x * 0.32 + uTime * 1.6) * 1.8 +
        cos(local.z * 0.27 - uTime * 1.1) * 1.6 +
        sin(length(local.xz) * 0.45 - uTime * 2.2) * 1.2);
    }
    vec3 target = uTargetMat * (local * uTargetScale);

    // Spring toward the shape; per-particle stiffness staggers the morph.
    vec3 acc = (target - pos) * uSpring * uSpringMul * (0.45 + 1.1 * seed);
    acc += flow(pos, uTime + seed * 4.0) * uTurb;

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

    acc += normalize(pos + vec3(1e-4)) * uBurst * (0.35 + seed);

    vel += acc * uDt;
    vel *= pow(uDamping, uDt * 60.0);
    float sp = length(vel);
    if (sp > 90.0) vel *= 90.0 / sp;

    gl_FragColor = vec4(vel, 1.0);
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
      uEmit:        { value: emit },
      uEmitCfg:     { value: emitCfg },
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
