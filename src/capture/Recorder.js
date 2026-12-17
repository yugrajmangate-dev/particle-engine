/**
 * Recorder — clips and snapshots of the canvas, with a small watermark.
 *
 * Frames are copied into a 2D canvas right after each render (WebGL's buffer
 * is only valid until the browser composites), which also lets us stamp the
 * watermark. Music played through the app is mixed into the clip.
 */

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export class Recorder {
  constructor() {
    this.recording = false;
    this.startedAt = 0;
    this.maxSeconds = 20;
    this.onState = null;      // (recording: boolean) => void
    this._canvas = document.createElement('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._rec = null;
    this._chunks = [];
    this._snapshotQueued = false;
    this.watermark = `${location.host}${location.pathname}`.replace(/\/$/, '');
  }

  static get supported() {
    return typeof MediaRecorder !== 'undefined' && !!HTMLCanvasElement.prototype.captureStream;
  }

  static pickMime() {
    return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported?.(m)) ?? '';
  }

  /** Call right after each render with the WebGL canvas. */
  frame(glCanvas) {
    if (!this.recording && !this._snapshotQueued) return;
    const c = this._canvas;
    // Cap at 1080p-ish to keep encoders happy.
    const scale = Math.min(1, 1920 / Math.max(glCanvas.width, glCanvas.height));
    const w = Math.round((glCanvas.width * scale) / 2) * 2;
    const h = Math.round((glCanvas.height * scale) / 2) * 2;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = this._ctx;
    ctx.drawImage(glCanvas, 0, 0, w, h);
    this._drawWatermark(ctx, w, h);

    if (this._snapshotQueued) {
      this._snapshotQueued = false;
      c.toBlob((b) => b && download(b, `particle-engine-${stamp()}.png`), 'image/png');
    }
    if (this.recording && performance.now() - this.startedAt > this.maxSeconds * 1000) this.stop();
  }

  _drawWatermark(ctx, w, h) {
    const s = Math.max(11, Math.round(h * 0.018));
    ctx.save();
    ctx.font = `600 ${s}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.shadowColor = 'rgba(0,229,255,0.6)';
    ctx.shadowBlur = s * 0.8;
    ctx.fillText(`PARTICLE ENGINE · ${this.watermark}`, w - s * 1.2, h - s * 1.0);
    ctx.restore();
  }

  snapshot() { this._snapshotQueued = true; }

  /** @param {MediaStream|null} audio music to mix in */
  start(audio = null) {
    if (this.recording || !Recorder.supported) return false;
    const stream = this._canvas.captureStream(60);
    audio?.getAudioTracks().forEach((t) => stream.addTrack(t));
    const mimeType = Recorder.pickMime();
    this._rec = new MediaRecorder(stream, { mimeType: mimeType || undefined, videoBitsPerSecond: 14_000_000 });
    this._chunks = [];
    this._rec.ondataavailable = (e) => { if (e.data.size) this._chunks.push(e.data); };
    this._rec.onstop = () => {
      const type = this._rec.mimeType || mimeType || 'video/webm';
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      download(new Blob(this._chunks, { type }), `particle-engine-${stamp()}.${ext}`);
      this._chunks = [];
    };
    this._rec.start(250);
    this.recording = true;
    this.startedAt = performance.now();
    this.onState?.(true);
    return true;
  }

  stop() {
    if (!this.recording) return;
    this.recording = false;
    this._rec?.stop();
    this.onState?.(false);
  }

  toggle(audio) { return this.recording ? (this.stop(), false) : this.start(audio); }

  get elapsed() { return this.recording ? (performance.now() - this.startedAt) / 1000 : 0; }
}
