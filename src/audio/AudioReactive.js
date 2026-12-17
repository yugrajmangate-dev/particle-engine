/**
 * AudioReactive — turns microphone input or a music file into visual drivers:
 * a 64-band log spectrum (uploaded to the GPU), bass / mid / high levels and
 * beat events. Everything runs locally through the Web Audio API.
 */

import * as THREE from 'three';

export const BANDS = 64;
const MIN_HZ = 32;
const MAX_HZ = 14000;

export class AudioReactive {
  constructor() {
    this.mode = 'off';           // 'off' | 'mic' | 'file'
    this.trackName = '';
    this.bands = new Float32Array(BANDS);
    this.level = 0;
    this.bass = 0;
    this.mid = 0;
    this.high = 0;
    this.beat = 0;               // 1 on a beat, decays
    this.onBeat = null;

    this.texture = new THREE.DataTexture(this.bands, BANDS, 1, THREE.RedFormat, THREE.FloatType);
    this.texture.needsUpdate = true;

    this._ctx = null;
    this._analyser = null;
    this._source = null;
    this._stream = null;
    this._el = null;
    this._recordDest = null;
    this._gain = 1;              // automatic gain: adapts to quiet mics and loud songs
    this._bassAvg = 0;
    this._lastBeat = 0;
  }

  get active() { return this.mode !== 'off'; }

  async _context() {
    if (!this._ctx) {
      this._ctx = new (window.AudioContext || window.webkitAudioContext)();
      this._analyser = this._ctx.createAnalyser();
      this._analyser.fftSize = 2048;
      this._analyser.smoothingTimeConstant = 0.55;
      this._freq = new Float32Array(this._analyser.frequencyBinCount);
      this._edges = this._bandEdges();
    }
    if (this._ctx.state === 'suspended') await this._ctx.resume();
    return this._ctx;
  }

  /** FFT bin ranges for log-spaced bands. */
  _bandEdges() {
    const nyquist = this._ctx.sampleRate / 2;
    const bins = this._analyser.frequencyBinCount;
    const edges = [];
    for (let b = 0; b <= BANDS; b++) {
      const hz = MIN_HZ * (MAX_HZ / MIN_HZ) ** (b / BANDS);
      edges.push(Math.min(bins - 1, Math.max(1, Math.round((hz / nyquist) * bins))));
    }
    return edges;
  }

  /** Listen to the microphone (not played back, so no feedback). */
  async useMic() {
    this.stop();
    const ctx = await this._context();
    this._stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    this._source = ctx.createMediaStreamSource(this._stream);
    this._source.connect(this._analyser);
    this.mode = 'mic';
    this.trackName = 'Microphone';
  }

  /** Play a music file through the speakers and visualize it. @param {File} file */
  async useFile(file) {
    this.stop();
    const ctx = await this._context();
    const el = new Audio();
    el.src = URL.createObjectURL(file);
    el.loop = true;
    el.crossOrigin = 'anonymous';
    this._el = el;
    this._source = ctx.createMediaElementSource(el);
    this._source.connect(this._analyser);
    this._source.connect(ctx.destination);
    if (this._recordDest) this._source.connect(this._recordDest);
    await el.play();
    this.mode = 'file';
    this.trackName = file.name.replace(/\.[^.]+$/, '');
  }

  /** An audio stream of the music, for recordings (null for mic / off). */
  recordingStream() {
    if (this.mode !== 'file' || !this._ctx) return null;
    if (!this._recordDest) {
      this._recordDest = this._ctx.createMediaStreamDestination();
      this._source.connect(this._recordDest);
    }
    return this._recordDest.stream;
  }

  stop() {
    this._source?.disconnect();
    this._source = null;
    this._stream?.getTracks().forEach((t) => t.stop());
    this._stream = null;
    if (this._el) {
      this._el.pause();
      URL.revokeObjectURL(this._el.src);
      this._el = null;
    }
    this._recordDest = null;
    this.mode = 'off';
    this.trackName = '';
  }

  /** @param {number} dt @param {number} time seconds */
  update(dt, time) {
    const b = this.bands;
    if (!this.active) {
      // Let everything fall to zero smoothly.
      const k = Math.exp(-dt * 6);
      for (let i = 0; i < BANDS; i++) b[i] *= k;
      this.bass *= k; this.mid *= k; this.high *= k; this.level *= k; this.beat *= k;
      this.texture.needsUpdate = true;
      return;
    }

    this._analyser.getFloatFrequencyData(this._freq);
    const e = this._edges;
    let peak = 0;
    const raw = this._raw ??= new Float32Array(BANDS);
    for (let i = 0; i < BANDS; i++) {
      let sum = 0;
      let n = 0;
      for (let j = e[i]; j <= Math.max(e[i], e[i + 1] - 1); j++) { sum += 10 ** (this._freq[j] / 20); n++; }
      // magnitude → perceptual 0..1 (–80 dB … –10 dB)
      const db = 20 * Math.log10(sum / n + 1e-9);
      raw[i] = Math.min(1, Math.max(0, (db + 80) / 70));
      peak = Math.max(peak, raw[i]);
    }

    // Automatic gain: chase the loudest band so quiet rooms still move things.
    const want = peak > 0.05 ? 0.85 / peak : this._gain;
    this._gain += (Math.min(4, Math.max(0.6, want)) - this._gain) * (1 - Math.exp(-dt * 0.8));

    const release = Math.exp(-dt * 7);
    for (let i = 0; i < BANDS; i++) {
      const v = Math.min(1, (raw[i] * this._gain) ** 1.6);
      b[i] = Math.max(v, b[i] * release);           // fast attack, smooth release
    }
    const avg = (from, to) => { let s = 0; for (let i = from; i < to; i++) s += b[i]; return s / (to - from); };
    this.bass = avg(0, 10);
    this.mid = avg(10, 36);
    this.high = avg(36, BANDS);
    this.level = avg(0, BANDS);

    // Beat: bass jumps clearly above its recent average.
    this._bassAvg += (this.bass - this._bassAvg) * (1 - Math.exp(-dt * 3));
    this.beat *= Math.exp(-dt * 8);
    if (this.bass > this._bassAvg * 1.22 + 0.06 && this.bass > 0.25 && time - this._lastBeat > 0.28) {
      this._lastBeat = time;
      this.beat = 1;
      this.onBeat?.(this.bass);
    }
    this.texture.needsUpdate = true;
  }
}
