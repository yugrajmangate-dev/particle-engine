/**
 * Engine — turns input (hands, face, pointer, keys) into simulation
 * parameters and runs the frame loop.
 */

import * as THREE from 'three';
import { Stage } from './render/Stage.js';
import { ParticlePoints } from './render/ParticlePoints.js';
import { ParticleSim, EMITTER } from './sim/ParticleSim.js';
import { PointerInput } from './input/PointerInput.js';
import { SHAPES, PHYSICS, IDLE, QUALITY_TIERS } from './config.js';

const EMITTER_FOR_GESTURE = {
  OPEN:     { type: EMITTER.REPEL,   strength: 1.0,  radius: 6.5, at: 'palm' },
  FIST:     { type: EMITTER.VORTEX,  strength: 1.0,  radius: 3.0, at: 'palm' },
  POINT:    { type: EMITTER.ATTRACT, strength: 1.0,  radius: 5.0, at: 'tip'  },
  PEACE:    { type: EMITTER.REPEL,   strength: 0.35, radius: 4.0, at: 'palm' },
  THUMB_UP: { type: EMITTER.REPEL,   strength: 0.35, radius: 4.0, at: 'palm' },
  NONE:     { type: EMITTER.REPEL,   strength: 0.3,  radius: 4.0, at: 'palm' },
};

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Engine {
  /**
   * @param {HTMLElement} container
   * @param {string} quality key of QUALITY_TIERS
   */
  constructor(container, quality) {
    this.quality = quality;
    this.stage = new Stage(container);
    this.sim = new ParticleSim(this.stage.renderer, QUALITY_TIERS[quality].size);
    this.points = new ParticlePoints(this.sim.size);
    this.stage.scene.add(this.points.points);
    this.pointer = new PointerInput(this.stage.renderer.domElement);

    /** @type {import('./input/Vision.js').Vision|null} */
    this.vision = null;

    this.shapeIndex = 0;
    this.lastShapeChange = 0;
    this._listeners = new Set();

    // Eased simulation parameters
    this._rotY = 0;
    this._tiltX = 0;
    this._scale = 1;
    this._springMul = 1;
    this._wave = 0;
    this._burst = 0;
    this._turb = PHYSICS.turbulence;
    this._emitStrength = [0, 0, 0];
    this._emitPos = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    this._emitType = [EMITTER.OFF, EMITTER.OFF, EMITTER.OFF];
    this._emitRadius = [4, 4, 4];
    this._targetScale = 1;
    this._prevGesture = ['NONE', 'NONE'];
    this._gestureCooldown = 0;
    this._eyesClosedFor = 0;
    this._blinkArmed = true;
    this._mat4 = new THREE.Matrix4();
    this._euler = new THREE.Euler();
    this._tmp = new THREE.Vector3();

    // Frame stats / adaptive resolution
    this.fps = 60;
    this._frames = 0;
    this._fpsT = 0;
    this._slowFor = 0;
    this._fastFor = 0;

    this.time = 0;
    this._last = performance.now();
    this._idleCycleT = 0;

    this.setShape(0, 'init');
    this.sim.warm(SHAPES.map((s) => s.id));
    this.stage.renderer.setAnimationLoop(() => this._frame());
  }

  /* ── Public API ── */

  /** Subscribe to events: shape, burst. */
  on(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }
  _emit(type, data) { for (const fn of this._listeners) fn(type, data); }

  get shape() { return SHAPES[this.shapeIndex]; }
  get particleCount() { return this.sim.count; }

  setShape(i, source = 'user') {
    const n = SHAPES.length;
    this.shapeIndex = ((i % n) + n) % n;
    const s = SHAPES[this.shapeIndex];
    this.sim.setShape(s.id);
    this.points.setPalette(s.palette, source === 'init');
    this.lastShapeChange = this.time;
    if (source !== 'idle') this._idleCycleT = 0;
    this._emit('shape', { shape: s, index: this.shapeIndex, source });
  }

  nextShape(dir = 1, source = 'user') { this.setShape(this.shapeIndex + dir, source); }

  burst(strength = 1) {
    this._burst = PHYSICS.burstStrength * strength;
    this._emit('burst');
  }

  attachVision(vision) { this.vision = vision; }

  /* ── Frame ── */

  _frame() {
    const now = performance.now();
    const rawDt = (now - this._last) / 1000;
    this._last = now;
    const dt = Math.min(rawDt, PHYSICS.maxDt);
    this.time += dt;

    this._measure(rawDt);
    this._applyInput(dt, now);
    this._applyMotion(dt);

    this.sim.step(dt, this.time);
    this.stage.zoom += (this.pointer.zoom - this.stage.zoom) * (1 - Math.exp(-dt * 6));
    this.stage.update(dt, this.time);
    this.points.update(this.sim, this.time, dt, this.stage.viewportHeight);
    this.stage.render();
  }

  _applyInput(dt, now) {
    const v = this.vision?.active ? this.vision : null;
    const targets = [null, null, null];
    let vortex = false;
    let handsPresent = 0;

    // Hands → emitter slots 0 and 1
    if (v) {
      this._gestureCooldown = Math.max(0, this._gestureCooldown - dt);
      v.hands.forEach((hand, i) => {
        const prev = this._prevGesture[i];
        this._prevGesture[i] = hand.present ? hand.gesture : 'NONE';
        if (!hand.present) return;
        handsPresent++;

        // Edge-triggered gestures
        if (hand.gesture !== prev && this._gestureCooldown === 0) {
          if (hand.gesture === 'PEACE') { this.nextShape(1, 'gesture'); this._gestureCooldown = 1.0; }
          if (hand.gesture === 'THUMB_UP') { this.burst(1); this._gestureCooldown = 1.0; }
        }

        const cfg = EMITTER_FOR_GESTURE[hand.gesture] ?? EMITTER_FOR_GESTURE.NONE;
        const p = cfg.at === 'tip' ? hand.tip : hand.palm;
        targets[i] = { ...cfg, x: p.x, y: p.y };
        if (cfg.type === EMITTER.VORTEX) vortex = true;
      });
    }

    // Two open hands: spread them apart to stretch the shape.
    let stretch = 1;
    if (v && v.hands[0].present && v.hands[1].present
        && v.hands[0].gesture === 'OPEN' && v.hands[1].gesture === 'OPEN') {
      const d = Math.hypot(v.hands[0].palm.x - v.hands[1].palm.x, v.hands[0].palm.y - v.hands[1].palm.y);
      stretch = THREE.MathUtils.clamp(0.45 + d * 1.6, 0.5, 1.8);
      // Hands are framing the shape: don't also shove it around.
      targets[0].strength = targets[1].strength = 0.25;
    }

    // Pointer → slot 2
    const ptr = this.pointer;
    if (ptr.present) {
      if (ptr.mode === 'vortex') { targets[2] = { type: EMITTER.VORTEX, strength: 1, radius: 3, x: ptr.x, y: ptr.y }; vortex = true; }
      else if (ptr.mode === 'repel') targets[2] = { type: EMITTER.REPEL, strength: 1.3, radius: 7.5, x: ptr.x, y: ptr.y };
      else if (ptr.idleFor(now) < 1.5) targets[2] = { type: EMITTER.REPEL, strength: 0.4, radius: 4, x: ptr.x, y: ptr.y };
    }

    // Ease emitters on and off so forces never pop.
    const k = 1 - Math.exp(-dt * 10);
    for (let i = 0; i < 3; i++) {
      const t = targets[i];
      const want = t ? t.strength : 0;
      this._emitStrength[i] += (want - this._emitStrength[i]) * k;
      if (t) {
        this.stage.screenToWorld(t.x, t.y, this._tmp);
        // Snap on first appearance, then follow smoothly.
        if (this._emitStrength[i] < 0.05) this._emitPos[i].copy(this._tmp);
        else this._emitPos[i].lerp(this._tmp, 1 - Math.exp(-dt * 25));
        this._emitType[i] = t.type;
        this._emitRadius[i] = t.radius;
      }
      const s = this._emitStrength[i];
      this.sim.setEmitter(i, s > 0.01 ? this._emitPos[i] : null, this._emitType[i], s, this._emitRadius[i]);
    }

    // Black holes loosen the shape's hold on every particle.
    const springWant = vortex ? 0.08 : 1;
    this._springMul += (springWant - this._springMul) * (1 - Math.exp(-dt * (vortex ? 6 : 1.5)));

    // Face: head → parallax, jaw → expand, smile → turbulence, held blink → burst
    let expand = 1;
    let turb = PHYSICS.turbulence;
    const face = v?.face;
    if (face?.present) {
      this.stage.setParallax(face.headX, face.headY);
      expand = 1 + face.jaw * 0.7;
      turb *= 1 + face.smile * 2.5;
      if (face.blink > 0.55) {
        this._eyesClosedFor += dt;
        if (this._eyesClosedFor > 0.45 && this._blinkArmed) { this.burst(0.8); this._blinkArmed = false; }
      } else {
        this._eyesClosedFor = 0;
        this._blinkArmed = true;
      }
    } else if (ptr.present && ptr.mode === 'hover') {
      this.stage.setParallax((ptr.x - 0.5) * 0.35, -(ptr.y - 0.5) * 0.25);
    } else {
      this.stage.setParallax(0, 0);
    }
    this._targetScale = stretch * expand;
    this._turb += (turb - this._turb) * (1 - Math.exp(-dt * 3));

    // Idle: cycle shapes on their own.
    const idle = handsPresent === 0 && ptr.idleFor(now) > IDLE.startAfter
      && this.time - this.lastShapeChange > IDLE.startAfter;
    if (idle) {
      this._idleCycleT += dt;
      if (this._idleCycleT > IDLE.cycleEvery) { this._idleCycleT = 0; this.nextShape(1, 'idle'); }
    } else {
      this._idleCycleT = 0;
    }
    this.idle = idle;
    this.handsPresent = handsPresent;
  }

  _applyMotion(dt) {
    const id = this.shape.id;
    const spin = PHYSICS.autoRotate * (reducedMotion ? 0.3 : 1) * (id === 'GALAXY' ? 0.6 : 1);
    this._rotY += spin * dt;
    const tiltWant = { GALAXY: 0.5, PLANET: 0.18, WAVE: 0.42, TORUS: 1.05, KNOT: 0.35 }[id] ?? 0;
    this._tiltX += (tiltWant - this._tiltX) * (1 - Math.exp(-dt * 2));
    this._scale += (this._targetScale - this._scale) * (1 - Math.exp(-dt * 4));
    this._wave += ((id === 'WAVE' ? 1 : 0) - this._wave) * (1 - Math.exp(-dt * 2));
    this._burst *= Math.exp(-dt * 7);

    this._euler.set(this._tiltX, this._rotY, 0, 'XYZ');
    this._mat4.makeRotationFromEuler(this._euler);
    const u = this.sim.uniforms;
    u.uTargetMat.value.setFromMatrix4(this._mat4);
    u.uTargetScale.value = this._scale;
    u.uSpringMul.value = this._springMul;
    u.uWave.value = this._wave;
    u.uBurst.value = this._burst;
    u.uTurb.value = this._turb * (reducedMotion ? 0.4 : 1);
  }

  /** FPS tracking and adaptive pixel ratio (cheapest lever on fill-rate). */
  _measure(rawDt) {
    this._frames++;
    this._fpsT += rawDt;
    if (this._fpsT < 1) return;
    this.fps = Math.round(this._frames / this._fpsT);
    this._frames = 0;
    this._fpsT = 0;
    if (this.time < 3 || document.hidden) return;

    const st = this.stage;
    if (this.fps < 45) { this._slowFor++; this._fastFor = 0; }
    else if (this.fps >= 58) { this._fastFor++; this._slowFor = 0; }
    else { this._slowFor = 0; this._fastFor = 0; }

    if (this._slowFor >= 2 && st.pixelRatio > 0.75) {
      st.setPixelRatio(Math.max(0.75, st.pixelRatio - 0.25));
      this._slowFor = 0;
    } else if (this._fastFor >= 8 && st.pixelRatio < st.maxPixelRatio) {
      st.setPixelRatio(Math.min(st.maxPixelRatio, st.pixelRatio + 0.25));
      this._fastFor = 0;
    }
  }
}
