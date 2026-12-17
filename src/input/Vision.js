/**
 * Vision — camera, MediaPipe Tasks hand & face landmarkers, and the
 * per-frame interpretation of their output.
 *
 * The WebAssembly runtime is bundled from the npm package (same version as the
 * JS API, served from this site), so it can't drift out of sync with a CDN.
 * Model weights come from Google's versioned model bucket.
 */

import { HandLandmarker, FaceLandmarker } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';
import { classifyGesture, pinchPoint, Stabilizer, OneEuro } from './gestures.js';
import { faceTrianglesFromEdges } from '../sim/avatarTopology.js';

const MODELS = {
  hand: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  face: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
};

/** Fraction of the camera frame (centered) that maps to the full screen. */
const REACH = 0.78;
const HAND_HOLD_MS = 180;
const MAX_FPS = 30;

function remap(v) {
  return Math.min(1, Math.max(0, (v - (1 - REACH) / 2) / REACH));
}

class HandSlot {
  constructor(label) {
    this.label = label;
    this.present = false;
    this.lastSeen = 0;
    this.gesture = 'NONE';
    this.stable = new Stabilizer(4);
    this.f = {
      px: new OneEuro(), py: new OneEuro(), tx: new OneEuro(), ty: new OneEuro(),
      gx: new OneEuro(), gy: new OneEuro(),
    };
    /** Screen-space (0..1, y down, mirrored) palm center, index tip and pinch point. */
    this.palm = { x: 0.5, y: 0.5 };
    this.tip = { x: 0.5, y: 0.5 };
    this.pinch = { x: 0.5, y: 0.5 };
    this.landmarks = null;
  }

  update(lm, aspect, tSec, nowMs) {
    this.landmarks = lm;
    this.lastSeen = nowMs;
    if (!this.present) { for (const k in this.f) this.f[k].reset(); }
    this.present = true;
    this.stable.push(classifyGesture(lm, aspect));
    this.gesture = this.stable.value;

    // Palm center: average of wrist and the four knuckles.
    const ids = [0, 5, 9, 13, 17];
    let x = 0, y = 0;
    for (const i of ids) { x += lm[i].x; y += lm[i].y; }
    x /= ids.length; y /= ids.length;

    this.palm.x = this.f.px.filter(remap(1 - x), tSec);
    this.palm.y = this.f.py.filter(remap(y), tSec);
    this.tip.x = this.f.tx.filter(remap(1 - lm[8].x), tSec);
    this.tip.y = this.f.ty.filter(remap(lm[8].y), tSec);
    const g = pinchPoint(lm);
    this.pinch.x = this.f.gx.filter(remap(1 - g.x), tSec);
    this.pinch.y = this.f.gy.filter(remap(g.y), tSec);
  }

  expire(nowMs) {
    if (this.present && nowMs - this.lastSeen > HAND_HOLD_MS) {
      this.present = false;
      this.landmarks = null;
      this.stable.reset();
      this.gesture = 'NONE';
    }
  }
}

export class Vision {
  constructor() {
    this.hands = [new HandSlot('Left'), new HandSlot('Right')];
    this.face = {
      enabled: true, present: false,
      headX: 0, headY: 0, jaw: 0, blink: 0, smile: 0,
    };
    this.running = false;
    this.preview = null;
    this.delegate = 'GPU';
    /** Raw face mesh (478 points) from the latest frame, or null. */
    this.faceLandmarks = null;
    /** Increments on every processed camera frame. */
    this.frame = 0;
    /** Run the face model every Nth frame (1 in mirror mode). */
    this.faceEvery = 2;
    this.aspect = 4 / 3;
    this._handLm = null;
    this._faceLm = null;
    this._video = null;
    this._stream = null;
    this._frame = 0;
    this._lastRun = 0;
    this._fhx = new OneEuro({ minCutoff: 0.6, beta: 0.01 });
    this._fhy = new OneEuro({ minCutoff: 0.6, beta: 0.01 });
    this.inferenceMs = 0;
  }

  /**
   * Load the models. Call after camera permission is granted.
   * @param {(msg:string, pct:number)=>void} onProgress
   * @param {{face?: boolean}} opts
   */
  async load(onProgress, { face = true } = {}) {
    this.face.enabled = face;
    onProgress?.('Loading vision runtime…', 15);
    onProgress?.('Loading hand model…', 35);
    this._handLm = await this._make(HandLandmarker, {
      baseOptions: { modelAssetPath: MODELS.hand },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.55,
      minTrackingConfidence: 0.5,
    });

    if (face) {
      onProgress?.('Loading face model…', 70);
      await this.enableFace();
    }
    onProgress?.('Vision ready', 95);
  }

  async _make(Cls, opts) {
    const fileset = { wasmLoaderPath, wasmBinaryPath };
    try {
      return await Cls.createFromOptions(fileset, { ...opts, baseOptions: { ...opts.baseOptions, delegate: 'GPU' } });
    } catch (err) {
      console.warn(`[vision] GPU delegate failed for ${Cls.name}, falling back to CPU`, err);
      this.delegate = 'CPU';
      return Cls.createFromOptions(fileset, { ...opts, baseOptions: { ...opts.baseOptions, delegate: 'CPU' } });
    }
  }

  /** Load the face model on demand (mirror mode needs it). */
  async enableFace() {
    if (!this._faceLm) {
      this._faceLoading ??= this._make(FaceLandmarker, {
        baseOptions: { modelAssetPath: MODELS.face },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
      });
      this._faceLm = await this._faceLoading;
    }
    this.face.enabled = true;
  }

  /** Mesh topology for mirror mode (face triangles, feature contours, hand bones). */
  static topology() {
    const pairs = (conns, boost = 1) => conns.map(({ start, end }) => [start, end, boost]);
    const F = FaceLandmarker;
    return {
      faceTris: faceTrianglesFromEdges(F.FACE_LANDMARKS_TESSELATION),
      // Iris center + two perpendicular rim points (refined landmarks 468–477).
      irises: [[468, 469, 470], [473, 474, 475]],
      contours: [
        ...pairs(F.FACE_LANDMARKS_LEFT_EYE, 1.6), ...pairs(F.FACE_LANDMARKS_RIGHT_EYE, 1.6),
        ...pairs(F.FACE_LANDMARKS_LIPS, 1.3),
        ...pairs(F.FACE_LANDMARKS_LEFT_EYEBROW), ...pairs(F.FACE_LANDMARKS_RIGHT_EYEBROW),
        ...pairs(F.FACE_LANDMARKS_FACE_OVAL, 0.8),
      ],
      handBones: HandLandmarker.HAND_CONNECTIONS.map(({ start, end }) => [start, end]),
    };
  }

  /** @param {MediaStream} stream */
  async start(stream) {
    this._stream = stream;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.srcObject = stream;
    await video.play();
    this._video = video;
    this.running = true;
    this._schedule();
  }

  stop() {
    this.running = false;
    this._stream?.getTracks().forEach((t) => t.stop());
    this._stream = null;
    if (this._video) this._video.srcObject = null;
    this._video = null;
    for (const h of this.hands) { h.present = false; h.landmarks = null; h.stable.reset(); h.gesture = 'NONE'; }
    this.face.present = false;
    this.faceLandmarks = null;
    this.frame++;
  }

  get active() { return this.running; }

  /** Attach a canvas to draw a mirrored camera preview with the hand skeleton. */
  setPreview(canvas) { this.preview = canvas; }

  _schedule() {
    if (!this.running) return;
    const v = this._video;
    if (v && 'requestVideoFrameCallback' in v) v.requestVideoFrameCallback(() => this._tick());
    else requestAnimationFrame(() => this._tick());
  }

  _tick() {
    if (!this.running) return;
    const now = performance.now();
    if (now - this._lastRun >= 1000 / MAX_FPS - 2 && this._video?.readyState >= 2) {
      this._lastRun = now;
      try { this._infer(now); } catch (err) { console.warn('[vision] frame skipped', err); }
    }
    this._schedule();
  }

  _infer(now) {
    const video = this._video;
    const aspect = video.videoWidth / (video.videoHeight || 1);
    this.aspect = aspect;
    const t = now / 1000;
    const t0 = performance.now();

    const res = this._handLm.detectForVideo(video, now);
    const seen = [false, false];
    res.landmarks?.forEach((lm, i) => {
      // MediaPipe labels handedness for a mirrored image; the raw camera feed
      // isn't mirrored, so its labels are swapped relative to the user's hands.
      const raw = res.handedness?.[i]?.[0]?.categoryName;
      let slot = raw === 'Left' ? 1 : 0;
      if (seen[slot]) slot = 1 - slot;
      if (seen[slot]) return;
      seen[slot] = true;
      this.hands[slot].update(lm, aspect, t, now);
    });
    for (const h of this.hands) h.expire(now);

    // Face usually runs at half rate (head pose and expressions change
    // slowly); mirror mode needs every frame.
    if (this._faceLm && this.face.enabled && (this._frame++ % this.faceEvery) === 0) {
      const fr = this._faceLm.detectForVideo(video, now);
      this._readFace(fr, t);
    }
    this.frame++;

    this.inferenceMs = this.inferenceMs * 0.9 + (performance.now() - t0) * 0.1;
    if (this.preview && this.preview.offsetParent !== null) this._drawPreview();
  }

  _readFace(fr, t) {
    const lm = fr.faceLandmarks?.[0];
    const f = this.face;
    this.faceLandmarks = lm ?? null;
    if (!lm) { f.present = false; return; }
    f.present = true;
    const nose = lm[1];
    f.headX = Math.max(-1, Math.min(1, this._fhx.filter((0.5 - nose.x) * 2.6, t)));
    f.headY = Math.max(-1, Math.min(1, this._fhy.filter((0.5 - nose.y) * 2.6, t)));

    const shapes = fr.faceBlendshapes?.[0]?.categories;
    if (shapes) {
      const get = (name) => shapes.find((c) => c.categoryName === name)?.score ?? 0;
      f.jaw = f.jaw * 0.5 + get('jawOpen') * 0.5;
      f.blink = Math.min(get('eyeBlinkLeft'), get('eyeBlinkRight'));
      f.smile = f.smile * 0.6 + ((get('mouthSmileLeft') + get('mouthSmileRight')) / 2) * 0.4;
    }
  }

  _drawPreview() {
    const c = this.preview;
    const ctx = c.getContext('2d');
    const w = c.width, h = c.height;
    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.globalAlpha = 0.85;
    ctx.drawImage(this._video, 0, 0, w, h);
    ctx.globalAlpha = 1;
    if (this.faceLandmarks) {
      ctx.fillStyle = 'rgba(100,255,218,0.75)';
      for (let i = 0; i < this.faceLandmarks.length; i += 3) {
        const p = this.faceLandmarks[i];
        ctx.fillRect(p.x * w - 0.75, p.y * h - 0.75, 1.5, 1.5);
      }
    }
    ctx.lineWidth = 2;
    const conns = HandLandmarker.HAND_CONNECTIONS;
    this.hands.forEach((hand, i) => {
      const lm = hand.landmarks;
      if (!lm) return;
      ctx.strokeStyle = i === 0 ? '#00e5ff' : '#ff4081';
      ctx.beginPath();
      for (const { start, end } of conns) {
        ctx.moveTo(lm[start].x * w, lm[start].y * h);
        ctx.lineTo(lm[end].x * w, lm[end].y * h);
      }
      ctx.stroke();
      ctx.fillStyle = '#fff';
      for (const p of lm) ctx.fillRect(p.x * w - 1.5, p.y * h - 1.5, 3, 3);
    });
    ctx.restore();
  }
}
