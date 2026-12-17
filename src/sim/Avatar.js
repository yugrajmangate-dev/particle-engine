/**
 * Mirror mode runtime: streams live face + hand landmarks to the GPU.
 *
 * Landmarks are mapped to world space, smoothed (One Euro per coordinate),
 * and packed into a 520×1 float texture. Particle bindings are built once, on
 * the first face we see, so the face surface is sampled by real triangle area.
 */

import * as THREE from 'three';
import { OneEuro } from '../input/gestures.js';
import {
  buildAvatarBindings, FACE_POINTS, HAND_POINTS, HAND_OFFSET, LANDMARK_TEXELS,
} from './avatarTopology.js';

export class Avatar {
  /** @param {import('./ParticleSim.js').ParticleSim} sim */
  constructor(sim) {
    this.sim = sim;
    this.topology = null;
    this.ready = false;
    this.data = new Float32Array(LANDMARK_TEXELS * 4);
    this.tex = new THREE.DataTexture(this.data, LANDMARK_TEXELS, 1, THREE.RGBAFormat, THREE.FloatType);
    this.tex.needsUpdate = true;
    this.filters = Array.from({ length: LANDMARK_TEXELS * 3 }, () => new OneEuro({ minCutoff: 1.4, beta: 0.06 }));
    this.presence = new THREE.Vector3();
    this.center = new THREE.Vector3();
    this.radius = 8;
    this._centerTarget = new THREE.Vector3();
    this._radiusTarget = 8;
    this._lastFrame = -1;
    this._wasPresent = [false, false, false];
    this._v = new THREE.Vector3();
    sim.uniforms.uLandmarks.value = this.tex;
  }

  /** @param {{ faceTris: Uint16Array, contours: Array, handBones: Array }} topo */
  setTopology(topo) { this.topology = topo; }

  _build(sample) {
    const { bindA, bindB } = buildAvatarBindings(this.sim.count, this.topology, sample);
    const mk = (d) => {
      const t = new THREE.DataTexture(d, this.sim.size, this.sim.size, THREE.RGBAFormat, THREE.FloatType);
      t.needsUpdate = true;
      return t;
    };
    this.sim.uniforms.uBindA.value = mk(bindA);
    this.sim.uniforms.uBindB.value = mk(bindB);
    this.ready = true;
  }

  /**
   * @param {import('../input/Vision.js').Vision} vision
   * @param {number} dt
   * @param {(p: {x:number,y:number,z:number}, out: THREE.Vector3, isHand: boolean) => THREE.Vector3} map
   *   normalized image landmark → world position
   */
  update(vision, dt, map) {
    const want = [
      !!vision.face.present && !!vision.faceLandmarks,
      !!vision.hands[0].landmarks,
      !!vision.hands[1].landmarks,
    ];

    this._map = map;
    if (vision.frame !== this._lastFrame) {
      this._lastFrame = vision.frame;
      const t = performance.now() / 1000;
      const face = vision.faceLandmarks;

      if (want[0] && face) {
        if (!this.ready && this.topology) {
          this._build(face.slice(0, FACE_POINTS).map((p) => {
            map(p, this._v, false);
            return [this._v.x, this._v.y, this._v.z];
          }));
        }
        this._pack(face, 0, FACE_POINTS, t, !this._wasPresent[0], false);
        // Head center and size drive the halo, the burst origin and the grab pivot.
        let sx = 0, sy = 0, sz = 0, minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < FACE_POINTS; i++) {
          const o = i * 4;
          sx += this.data[o]; sy += this.data[o + 1]; sz += this.data[o + 2];
          minY = Math.min(minY, this.data[o + 1]);
          maxY = Math.max(maxY, this.data[o + 1]);
        }
        this._centerTarget.set(sx / FACE_POINTS, sy / FACE_POINTS, sz / FACE_POINTS);
        this._radiusTarget = Math.max(3, (maxY - minY) * 0.5);
      }
      for (let h = 0; h < 2; h++) {
        const lm = vision.hands[h].landmarks;
        if (lm) this._pack(lm, HAND_OFFSET[h], HAND_POINTS, t, !this._wasPresent[1 + h], true);
      }
      this._wasPresent = want.slice();
      this.tex.needsUpdate = true;
    }

    const k = 1 - Math.exp(-dt * 5);
    this.presence.x += ((want[0] ? 1 : 0) - this.presence.x) * k;
    this.presence.y += ((want[1] ? 1 : 0) - this.presence.y) * k;
    this.presence.z += ((want[2] ? 1 : 0) - this.presence.z) * k;
    if (!want[0]) this._centerTarget.set(0, 0, 0);
    const kc = 1 - Math.exp(-dt * 8);
    this.center.lerp(this._centerTarget, kc);
    this.radius += (this._radiusTarget - this.radius) * kc;

    const u = this.sim.uniforms;
    u.uPoolOn.value.copy(this.presence);
    u.uFaceCenter.value.copy(this.center);
    u.uFaceRadius.value = this.radius;
  }

  _pack(lm, offset, n, t, reset, isHand) {
    for (let i = 0; i < n && i < lm.length; i++) {
      this._map(lm[i], this._v, isHand);
      const o = (offset + i) * 4;
      const f = (offset + i) * 3;
      if (reset) { this.filters[f].reset(); this.filters[f + 1].reset(); this.filters[f + 2].reset(); }
      this.data[o]     = this.filters[f].filter(this._v.x, t);
      this.data[o + 1] = this.filters[f + 1].filter(this._v.y, t);
      this.data[o + 2] = this.filters[f + 2].filter(this._v.z, t);
      this.data[o + 3] = 1;
    }
  }
}
