/**
 * Engine — turns input (hands, face, pointer, keys, music) into simulation
 * parameters and runs the frame loop.
 *
 * Modes:
 *   shape   one of the eight built-in shapes
 *   avatar  "You": particles rebuild your face and hands from the camera
 *   text    particles spell a message
 */

import * as THREE from 'three';
import { Stage } from './render/Stage.js';
import { ParticlePoints } from './render/ParticlePoints.js';
import { ParticleSim, EMITTER } from './sim/ParticleSim.js';
import { Avatar } from './sim/Avatar.js';
import { rasterizeText, sampleMask } from './sim/textShape.js';
import { PointerInput } from './input/PointerInput.js';
import { AudioReactive } from './audio/AudioReactive.js';
import { SHAPES, SPECIAL, PHYSICS, RENDER, IDLE, QUALITY_TIERS } from './config.js';

const EMITTER_FOR_GESTURE = {
  OPEN:     { type: EMITTER.REPEL,   strength: 1.0,  radius: 6.5, at: 'palm' },
  FIST:     { type: EMITTER.VORTEX,  strength: 1.0,  radius: 3.0, at: 'palm' },
  POINT:    { type: EMITTER.ATTRACT, strength: 1.0,  radius: 5.0, at: 'tip'  },
  PEACE:    { type: EMITTER.REPEL,   strength: 0.35, radius: 4.0, at: 'palm' },
  THUMB_UP: { type: EMITTER.REPEL,   strength: 0.35, radius: 4.0, at: 'palm' },
  PINCH:    { type: EMITTER.ATTRACT, strength: 0.18, radius: 3.0, at: 'pinch' },
  NONE:     { type: EMITTER.REPEL,   strength: 0.3,  radius: 4.0, at: 'palm' },
};

/** How much of the camera frame height maps onto the visible scene in mirror mode. */
const AVATAR_SCALE = 1.2;

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (dt, rate) => 1 - Math.exp(-dt * rate);

export class Engine {
  /**
   * @param {HTMLElement} container
   * @param {string} quality key of QUALITY_TIERS
   */
  constructor(container, quality) {
    this.quality = quality;
    this.stage = new Stage(container, { trails: quality !== 'low' });
    this.sim = new ParticleSim(this.stage.renderer, QUALITY_TIERS[quality].size);
    this.points = new ParticlePoints(this.sim.size);
    this.stage.scene.add(this.points.points);
    this.pointer = new PointerInput(this.stage.renderer.domElement);
    this.audio = new AudioReactive();
    this.sim.uniforms.uSpectrum.value = this.audio.texture;
    this.audio.onBeat = (bass) => this.burst(0.12 + 0.18 * bass, { shatter: false, source: 'beat' });
    this.avatar = new Avatar(this.sim);

    /** @type {import('./input/Vision.js').Vision|null} */
    this.vision = null;

    this.mode = 'shape';
    this.shapeIndex = 0;
    this.text = '';
    this.lastShapeChange = 0;
    this._listeners = new Set();

    // Eased simulation parameters
    this._spin = 0;
    this._tiltX = 0;
    this._scale = 1;
    this._targetScale = 1;
    this._springMul = 1;
    this._dim = 1;
    this._wave = 0;
    this._burst = 0;
    this._shatter = 0;
    this._avatarMix = 0;
    this._turb = PHYSICS.turbulence;
    this._burstCenter = new THREE.Vector3();

    // Grab & spin (pointer drag or hand pinch), with momentum
    this._yaw = 0;
    this._pitch = 0;
    this._yawVel = 0;
    this._pitchVel = 0;
    this._lastGrab = -Infinity;
    this.grabbing = false;

    // Emitters: slots 0/1 = hands, 2 = pointer
    this._emitStrength = [0, 0, 0];
    this._emitPos = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    this._emitType = [EMITTER.OFF, EMITTER.OFF, EMITTER.OFF];
    this._emitRadius = [4, 4, 4];
    this._prevGesture = ['NONE', 'NONE'];
    this._prevPinch = [null, null];
    this._gestureCooldown = 0;
    this._eyesClosedFor = 0;
    this._blinkArmed = true;

    this._mat4 = new THREE.Matrix4();
    this._euler = new THREE.Euler();
    this._tmp = new THREE.Vector3();
    this._mapAvatar = this._mapAvatar.bind(this);

    // Frame stats / adaptive resolution
    this.fps = 60;
    this._frames = 0;
    this._fpsT = 0;
    this._slowFor = 0;
    this._fastFor = 0;

    this.time = 0;
    this._last = performance.now();
    this._idleCycleT = 0;
    this.idle = false;
    this.handsPresent = 0;

    this.setShape(0, 'init');
    this.sim.warm(SHAPES.map((s) => s.id));
    this.stage.renderer.setAnimationLoop(() => this._frame());
  }

  /* ── Public API ── */

  /** Subscribe to events: shape, burst. */
  on(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }
  _emit(type, data) { for (const fn of this._listeners) fn(type, data); }

  /** What is on screen now: a shape, "You", or a text. */
  get current() {
    if (this.mode === 'avatar') return SPECIAL.AVATAR;
    if (this.mode === 'text') return { ...SPECIAL.TEXT, label: this.text };
    return SHAPES[this.shapeIndex];
  }

  get particleCount() { return this.sim.count; }

  _changed(source) {
    this.lastShapeChange = this.time;
    if (source !== 'idle') this._idleCycleT = 0;
    if (this.vision) this.vision.faceEvery = this.mode === 'avatar' ? 1 : 2;
    this._emit('shape', { shape: this.current, mode: this.mode, index: this.shapeIndex, source });
  }

  setShape(i, source = 'user') {
    const n = SHAPES.length;
    this.mode = 'shape';
    this.shapeIndex = ((i % n) + n) % n;
    const s = SHAPES[this.shapeIndex];
    this.sim.setShape(s.id);
    this.points.setPalette(s.palette, source === 'init');
    this._changed(source);
  }

  /** From a shape: the next one. From "You" or text: back to the last shape. */
  nextShape(dir = 1, source = 'user') {
    this.setShape(this.mode === 'shape' ? this.shapeIndex + dir : this.shapeIndex, source);
  }

  /** Mirror mode. Needs the camera with face tracking (the caller arranges that). */
  setAvatar(source = 'user') {
    this.mode = 'avatar';
    this.sim.setShape('SPHERE');   // what you see while no face is in view
    this.points.setPalette(SPECIAL.AVATAR.palette);
    this._yaw = 0;
    this._pitch = 0;
    this._changed(source);
  }

  /** Spell a message in particles. @returns {Promise<boolean>} */
  async setText(text, source = 'user') {
    const clean = text.trim().slice(0, 48);
    if (!clean) return false;
    const key = `text:${clean}`;
    if (!this.sim.hasShape(key)) {
      const r = await rasterizeText(clean);
      const data = r && sampleMask(r.mask, r.w, r.h, this.sim.count);
      if (!data) return false;
      this.sim.setCustomShape(key, data);
    } else {
      this.sim.setCustomShape(key);
    }
    this.mode = 'text';
    this.text = clean;
    this._yaw = 0;
    this._pitch = 0;
    this.points.setPalette(SPECIAL.TEXT.palette);
    this._changed(source);
    return true;
  }

  /**
   * @param {number} strength
   * @param {{ shatter?: boolean, source?: string }} [opts] shatter briefly lets go of the shape
   */
  burst(strength = 1, { shatter = true, source = 'user' } = {}) {
    // A face is smaller than the shapes and tracked with heavy damping: push harder.
    const k = this.mode === 'avatar' ? 4 : 1;
    this._burst = Math.max(this._burst, PHYSICS.burstStrength * strength * k);
    if (shatter) this._shatter = this.mode === 'avatar' ? 0.5 : 0.22;
    if (this.mode === 'avatar') this._burstCenter.copy(this.avatar.center);
    else this._burstCenter.set(0, 0, 0);
    this._emit('burst', { source });
  }

  attachVision(vision) {
    this.vision = vision;
    vision.faceEvery = this.mode === 'avatar' ? 1 : 2;
    if (!this.avatar.topology) this.avatar.setTopology(vision.constructor.topology());
  }

  /* ── Frame ── */

  _frame() {
    const now = performance.now();
    const rawDt = (now - this._last) / 1000;
    this._last = now;
    const dt = Math.min(rawDt, PHYSICS.maxDt);
    this.time += dt;

    this._measure(rawDt);
    this.pointer.update(now);
    this.audio.update(dt, this.time);
    this._applyInput(dt, now);
    this._applyMotion(dt);

    this.sim.step(dt, this.time);
    this.stage.zoom += (this.pointer.zoom - this.stage.zoom) * ease(dt, 6);
    this.stage.update(dt, this.time);
    this.points.update(this.sim, this.time, dt, this.stage.viewportHeight, {
      focus: this.stage.focusDistance,
      pixelRatio: this.stage.pixelRatio,
      sparkle: this.audio.high * 1.3,
      dim: (this._dim += (this._densityDim() - this._dim) * ease(dt, 3)),
    });
    this.stage.render();
  }

  /** Visible scene height at the origin, in world units. */
  _viewH() {
    return 2 * RENDER.cameraZ * Math.tan(THREE.MathUtils.degToRad(this.stage.camera.fov) / 2);
  }

  /**
   * Opacity scale for modes that pack every particle into a small area. Their
   * brightness grows with particles per screen area (higher tiers; sitting far
   * from the camera) until additive blending saturates to a white blob.
   * Reference: the low tier, with the face spanning half the view.
   */
  _densityDim() {
    if (this.mode === 'shape') return 1;
    const tierLoad = (this.points.baseAlpha * this.sim.count) / (0.69 * 36864);
    if (this.mode === 'text') return THREE.MathUtils.clamp(0.7 * tierLoad ** -0.8, 0.2, 1);
    const share = Math.max(0.06, this.avatar.radius / this._viewH());     // face half-height / view height
    const want = THREE.MathUtils.clamp((tierLoad * (0.25 / share) ** 2) ** -0.8, 0.2, 1);
    return 1 + (want - 1) * this.avatar.presence.x;
  }

  /** Normalized camera landmark → world position, mirrored like a selfie. */
  _mapAvatar(p, out, isHand) {
    const sy = this._viewH() * AVATAR_SCALE;
    const sx = sy * (this.vision?.aspect ?? 4 / 3);
    return out.set((0.5 - p.x) * sx, (0.5 - p.y) * sy, -(p.z ?? 0) * sx + (isHand ? 2.5 : 0));
  }

  _grab(dx, dy, dt) {
    const yd = dx * 5.0;
    const pd = dy * 3.6;
    this._yaw += yd;
    this._pitch = THREE.MathUtils.clamp(this._pitch + pd, -1.3, 1.3);
    if (dt > 0) {
      const k = ease(dt, 14);
      this._yawVel += (yd / dt - this._yawVel) * k;
      this._pitchVel += (pd / dt - this._pitchVel) * k;
    }
    this._lastGrab = this.time;
  }

  _applyInput(dt, now) {
    const v = this.vision?.active ? this.vision : null;
    const mirror = this.mode === 'avatar';
    const targets = [null, null, null];
    let vortex = false;
    let handsPresent = 0;
    let grabbing = false;

    // Hands → emitter slots 0 and 1, gestures, pinch-to-spin
    if (v) {
      this._gestureCooldown = Math.max(0, this._gestureCooldown - dt);
      v.hands.forEach((hand, i) => {
        const prev = this._prevGesture[i];
        const cur = hand.present ? hand.gesture : 'NONE';
        this._prevGesture[i] = cur;
        if (!hand.present) { this._prevPinch[i] = null; return; }
        handsPresent++;

        if (cur !== prev && this._gestureCooldown === 0) {
          // People pose with peace signs in mirror mode: don't switch shapes there.
          if (cur === 'PEACE' && !mirror) { this.nextShape(1, 'gesture'); this._gestureCooldown = 1.0; }
          if (cur === 'THUMB_UP') { this.burst(1, { source: 'gesture' }); this._gestureCooldown = 1.0; }
        }

        if (cur === 'PINCH') {
          grabbing = true;
          const p = this._prevPinch[i];
          if (p) this._grab(hand.pinch.x - p.x, hand.pinch.y - p.y, dt);
          this._prevPinch[i] = { x: hand.pinch.x, y: hand.pinch.y };
        } else {
          this._prevPinch[i] = null;
        }

        // In mirror mode your hands ARE particles: no force fields.
        if (mirror) return;
        const cfg = EMITTER_FOR_GESTURE[cur] ?? EMITTER_FOR_GESTURE.NONE;
        const p = hand[cfg.at];
        targets[i] = { ...cfg, x: p.x, y: p.y };
        if (cfg.type === EMITTER.VORTEX) vortex = true;
      });
    }

    // Two open palms: spread them apart to stretch the shape.
    let stretch = 1;
    if (!mirror && v && v.hands[0].present && v.hands[1].present
        && v.hands[0].gesture === 'OPEN' && v.hands[1].gesture === 'OPEN') {
      const d = Math.hypot(v.hands[0].palm.x - v.hands[1].palm.x, v.hands[0].palm.y - v.hands[1].palm.y);
      stretch = THREE.MathUtils.clamp(0.45 + d * 1.6, 0.5, 1.8);
      targets[0].strength = targets[1].strength = 0.25;
    }

    // Pointer → slot 2, or drag-to-spin
    const ptr = this.pointer;
    const drag = ptr.takeDrag();
    if (ptr.mode === 'rotate') { grabbing = true; this._grab(drag.x, drag.y, dt); }
    if (ptr.present) {
      if (ptr.mode === 'vortex') { targets[2] = { type: EMITTER.VORTEX, strength: 1, radius: 3, x: ptr.x, y: ptr.y }; vortex = true; }
      else if (ptr.mode === 'repel') targets[2] = { type: EMITTER.REPEL, strength: 1.3, radius: 7.5, x: ptr.x, y: ptr.y };
      else if (ptr.mode === 'hover' && ptr.idleFor(now) < 1.5) targets[2] = { type: EMITTER.REPEL, strength: 0.4, radius: 4, x: ptr.x, y: ptr.y };
    }
    this.grabbing = grabbing;

    // Ease emitters on and off so forces never pop.
    const k = ease(dt, 10);
    for (let i = 0; i < 3; i++) {
      const t = targets[i];
      this._emitStrength[i] += ((t ? t.strength : 0) - this._emitStrength[i]) * k;
      if (t) {
        this.stage.screenToWorld(t.x, t.y, this._tmp);
        if (this._emitStrength[i] < 0.05) this._emitPos[i].copy(this._tmp);
        else this._emitPos[i].lerp(this._tmp, ease(dt, 25));
        this._emitType[i] = t.type;
        this._emitRadius[i] = t.radius;
      }
      const s = this._emitStrength[i];
      this.sim.setEmitter(i, s > 0.01 ? this._emitPos[i] : null, this._emitType[i], s, this._emitRadius[i]);
    }

    // Black holes and bursts loosen the shape's hold on every particle.
    this._shatter = Math.max(0, this._shatter - dt);
    const springWant = this._shatter > 0 ? 0.03 : vortex ? 0.08 : 1;
    this._springMul += (springWant - this._springMul) * ease(dt, springWant < 1 ? 8 : 1.5);

    // Face: head → parallax, jaw → expand, smile → turbulence, held blink → burst.
    // In mirror mode the face is shown directly, so these are off.
    let expand = 1;
    let turb = PHYSICS.turbulence;
    const face = v?.face;
    if (face?.present && !mirror) {
      this.stage.setParallax(face.headX, face.headY);
      expand = 1 + face.jaw * 0.7;
      turb *= 1 + face.smile * 2.5;
      if (face.blink > 0.55) {
        this._eyesClosedFor += dt;
        if (this._eyesClosedFor > 0.45 && this._blinkArmed) { this.burst(0.8, { source: 'blink' }); this._blinkArmed = false; }
      } else {
        this._eyesClosedFor = 0;
        this._blinkArmed = true;
      }
    } else if (!mirror && ptr.present && ptr.mode === 'hover') {
      this.stage.setParallax((ptr.x - 0.5) * 0.35, -(ptr.y - 0.5) * 0.25);
    } else {
      this.stage.setParallax(0, 0);
    }

    // Music
    const a = this.audio;
    if (!mirror) expand *= 1 + a.bass * 0.22;
    turb += a.mid * 1.4;
    this.sim.uniforms.uAudio.value += ((a.active && !mirror ? 1 : 0) - this.sim.uniforms.uAudio.value) * ease(dt, 3);

    this._targetScale = stretch * expand;
    this._turb += (turb - this._turb) * ease(dt, 3);

    // Mirror mode streams landmarks to the GPU.
    if (v) this.avatar.update(v, dt, this._mapAvatar);
    const mixWant = mirror && this.avatar.ready && v ? 1 : 0;
    this._avatarMix += (mixWant - this._avatarMix) * ease(dt, 3);
    this.sim.uniforms.uAvatar.value = this._avatarMix;

    // Idle: cycle shapes on their own (music keeps them cycling as a visualizer).
    const idle = this.mode === 'shape' && handsPresent === 0 && !face?.present
      && ptr.idleFor(now) > IDLE.startAfter && this.time - this.lastShapeChange > IDLE.startAfter;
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
    const id = this.mode === 'shape' ? SHAPES[this.shapeIndex].id : this.mode.toUpperCase();
    const spinRate = this.mode === 'text' ? 0 : PHYSICS.autoRotate * (reducedMotion ? 0.3 : 1) * (id === 'GALAXY' ? 0.6 : 1);
    this._spin += spinRate * dt;

    // Momentum after letting go; drift back upright after a while.
    if (!this.grabbing) {
      this._yaw += this._yawVel * dt;
      this._pitch = THREE.MathUtils.clamp(this._pitch + this._pitchVel * dt, -1.3, 1.3);
      const fric = Math.exp(-dt * 1.8);
      this._yawVel *= fric;
      this._pitchVel *= fric;
      const since = this.time - this._lastGrab;
      if (this.mode !== 'shape' && since > 2.5) {
        // Mirror and text face the viewer again.
        const back = ease(dt, 1.2);
        this._yaw -= this._yaw * back;
        this._pitch -= this._pitch * back;
      } else if (since > 4) {
        this._pitch -= this._pitch * ease(dt, 0.8);
      }
    }

    const tiltWant = { GALAXY: 0.5, PLANET: 0.18, WAVE: 0.42, TORUS: 1.05, KNOT: 0.35 }[id] ?? 0;
    this._tiltX += (tiltWant - this._tiltX) * ease(dt, 2);
    this._scale += (this._targetScale - this._scale) * ease(dt, 4);
    this._wave += ((id === 'WAVE' ? 1 : 0) - this._wave) * ease(dt, 2);
    this._burst *= Math.exp(-dt * 7);

    const sway = this.mode === 'text' ? Math.sin(this.time * 0.45) * 0.28 : 0;
    this._euler.set(this._tiltX + this._pitch, this._spin + this._yaw + sway, 0, 'XYZ');
    this._mat4.makeRotationFromEuler(this._euler);
    const u = this.sim.uniforms;
    u.uTargetMat.value.setFromMatrix4(this._mat4);
    this._euler.set(this._pitch, this._yaw, 0, 'XYZ');
    this._mat4.makeRotationFromEuler(this._euler);
    u.uAvatarMat.value.setFromMatrix4(this._mat4);
    u.uTargetScale.value = this._scale;
    u.uSpringMul.value = this._springMul;
    u.uWave.value = this._wave;
    u.uBurst.value = this._burst;
    u.uBurstCenter.value.copy(this._burstCenter);
    u.uTurb.value = this._turb * (reducedMotion ? 0.4 : 1);

    // Trails: on for fast motion (morphs, black holes, bursts, spins, beats).
    let trail = this.mode === 'avatar' ? 0.3 : 0;
    if (this.time - this.lastShapeChange < 1.4) trail = Math.max(trail, 0.8);
    if (this._springMul < 0.5 || this._burst > 5) trail = 1;
    if (Math.abs(this._yawVel) > 1.2 || this.grabbing) trail = Math.max(trail, 0.7);
    trail = Math.max(trail, this.audio.beat * 0.6);
    if (reducedMotion) trail *= 0.4;
    this.stage.trail += (trail - this.stage.trail) * ease(dt, 4);
    this.stage.bloomBoost = this.audio.beat * 0.45 + Math.min(this._burst / PHYSICS.burstStrength, 1) * 0.25;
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
