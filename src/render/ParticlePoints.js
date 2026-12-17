/**
 * Draws the simulated particles as additive point sprites. Each vertex is just
 * a texture coordinate into the simulation's position/velocity textures.
 */

import * as THREE from 'three';
import { RENDER } from '../config.js';

const vertexShader = /* glsl */ `
  uniform sampler2D uPos;
  uniform sampler2D uVel;
  uniform float uSize;
  uniform float uViewportH;
  uniform float uTime;
  uniform vec3  uColorA;
  uniform vec3  uColorB;
  uniform vec3  uColorHot;
  attribute vec2 ref;
  varying vec3  vColor;
  varying float vAlpha;

  void main() {
    vec4 P = texture2D(uPos, ref);
    vec3 v = texture2D(uVel, ref).xyz;
    float seed = P.w;

    vec4 mv = modelViewMatrix * vec4(P.xyz, 1.0);
    gl_Position = projectionMatrix * mv;

    float speed = length(v);
    float heat  = smoothstep(4.0, 38.0, speed);
    vec3 base   = mix(uColorA, uColorB, smoothstep(0.15, 0.85, seed));
    vColor = mix(base, uColorHot, heat * 0.85);

    float twinkle = 0.82 + 0.18 * sin(uTime * (1.5 + seed * 3.0) + seed * 40.0);
    vAlpha = twinkle * (0.55 + 0.45 * seed) * (1.0 + heat * 0.6);

    // True perspective size in pixels: world size * focal length / depth.
    float px = uSize * (0.6 + 0.8 * seed) * projectionMatrix[1][1] * uViewportH * 0.5 / -mv.z;
    gl_PointSize = clamp(px, 1.0, 48.0);
    // Sub-pixel points fade rather than flicker.
    vAlpha *= clamp(px, 0.25, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uAlpha;
  varying vec3  vColor;
  varying float vAlpha;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d2 = dot(c, c) * 4.0;
    if (d2 > 1.0) discard;
    // Bright core with a soft gaussian falloff.
    float a = exp(-d2 * 3.5) + 0.35 * exp(-d2 * 12.0);
    gl_FragColor = vec4(vColor, a * vAlpha * uAlpha);
  }
`;

export class ParticlePoints {
  /** @param {number} size simulation texture edge */
  constructor(size) {
    const count = size * size;
    const ref = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      ref[i * 2]     = ((i % size) + 0.5) / size;
      ref[i * 2 + 1] = (Math.floor(i / size) + 0.5) / size;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('ref', new THREE.BufferAttribute(ref, 2));
    // Three needs a position attribute for draw-count; contents are unused.
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);

    // Keep total brightness similar across quality tiers.
    const alpha = THREE.MathUtils.clamp(0.42 * Math.sqrt(100000 / count), 0.22, 0.7);

    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uPos:       { value: null },
        uVel:       { value: null },
        uSize:      { value: RENDER.pointSize },
        uViewportH: { value: 800 },
        uTime:      { value: 0 },
        uAlpha:     { value: alpha },
        uColorA:    { value: new THREE.Color() },
        uColorB:    { value: new THREE.Color() },
        uColorHot:  { value: new THREE.Color() },
      },
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(geometry, this.material);
    this.points.frustumCulled = false;

    this._target = { a: new THREE.Color(), b: new THREE.Color(), hot: new THREE.Color() };
  }

  /** Set the palette to ease toward. @param {{a:string,b:string,hot:string}} p */
  setPalette(p, immediate = false) {
    this._target.a.set(p.a);
    this._target.b.set(p.b);
    this._target.hot.set(p.hot);
    if (immediate) {
      const u = this.material.uniforms;
      u.uColorA.value.copy(this._target.a);
      u.uColorB.value.copy(this._target.b);
      u.uColorHot.value.copy(this._target.hot);
    }
  }

  update(sim, time, dt, viewportH) {
    const u = this.material.uniforms;
    u.uPos.value = sim.positionTexture;
    u.uVel.value = sim.velocityTexture;
    u.uTime.value = time;
    u.uViewportH.value = viewportH;
    const k = 1 - Math.exp(-dt * 3);
    u.uColorA.value.lerp(this._target.a, k);
    u.uColorB.value.lerp(this._target.b, k);
    u.uColorHot.value.lerp(this._target.hot, k);
  }

  dispose() {
    this.points.geometry.dispose();
    this.material.dispose();
  }
}
