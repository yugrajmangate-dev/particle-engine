/**
 * Mouse / touch / pen input via Pointer Events.
 *
 * hover                     → gentle stir around the cursor
 * drag                      → grab & spin the shape (with momentum)
 * press and hold still      → black hole, which you can then drag around
 * hold right / Shift + hold → repel blast
 * wheel / two-finger pinch  → zoom
 */

const HOLD_MS = 280;
const DRAG_PX = 7;

export class PointerInput {
  /** @param {HTMLElement} el surface receiving events (the canvas) */
  constructor(el) {
    this.el = el;
    this.present = false;
    this.x = 0.5;
    this.y = 0.5;
    /** 'hover' | 'pending' | 'rotate' | 'vortex' | 'repel' */
    this.mode = 'hover';
    this.lastActivity = -Infinity;
    this.zoom = 1;
    this._dragX = 0;
    this._dragY = 0;
    this._downAt = 0;
    this._downPos = { x: 0, y: 0 };
    this._touches = new Map();
    this._pinchDist = 0;

    el.style.touchAction = 'none';
    el.addEventListener('pointermove', (e) => this._move(e));
    el.addEventListener('pointerdown', (e) => this._down(e));
    window.addEventListener('pointerup', (e) => this._up(e));
    window.addEventListener('pointercancel', (e) => this._up(e));
    el.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && this.mode === 'hover') this.present = false;
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = clampZoom(this.zoom * Math.exp(e.deltaY * 0.0012));
      this._touch();
    }, { passive: false });
  }

  _touch() { this.lastActivity = performance.now(); }

  _setPos(e) {
    const r = this.el.getBoundingClientRect();
    this.x = (e.clientX - r.left) / r.width;
    this.y = (e.clientY - r.top) / r.height;
  }

  _move(e) {
    if (e.pointerType === 'touch') {
      if (!this._touches.has(e.pointerId)) return;
      this._touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this._touches.size === 2) { this._pinch(); return; }
    }
    const px = this.x, py = this.y;
    this._setPos(e);
    this.present = true;
    this._touch();

    if (this.mode === 'pending') {
      const dx = e.clientX - this._downPos.x, dy = e.clientY - this._downPos.y;
      if (dx * dx + dy * dy > DRAG_PX * DRAG_PX) this.mode = 'rotate';
    }
    if (this.mode === 'rotate') {
      this._dragX += this.x - px;
      this._dragY += this.y - py;
    }
  }

  _down(e) {
    this.el.setPointerCapture?.(e.pointerId);
    if (e.pointerType === 'touch') {
      this._touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this._touches.size === 2) {
        this._pinchDist = this._touchDist();
        this.mode = 'hover';
        this.present = false;
        return;
      }
    }
    this._setPos(e);
    this.present = true;
    this._downAt = performance.now();
    this._downPos = { x: e.clientX, y: e.clientY };
    this.mode = e.button === 2 || e.shiftKey ? 'repel' : 'pending';
    this._touch();
  }

  _up(e) {
    if (e.pointerType === 'touch') {
      this._touches.delete(e.pointerId);
      if (this._touches.size === 0) this.present = false;
    }
    this.mode = 'hover';
    this._touch();
  }

  _touchDist() {
    const [a, b] = [...this._touches.values()];
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  }

  _pinch() {
    const d = this._touchDist();
    this.zoom = clampZoom(this.zoom * (this._pinchDist / d));
    this._pinchDist = d;
    this._touch();
  }

  /** Per frame: promote a still press into a black hole. */
  update(now = performance.now()) {
    if (this.mode === 'pending' && now - this._downAt > HOLD_MS) this.mode = 'vortex';
  }

  /** Drag since last call, in screen fractions. */
  takeDrag() {
    const d = { x: this._dragX, y: this._dragY };
    this._dragX = 0;
    this._dragY = 0;
    return d;
  }

  /** Seconds since the last pointer interaction. */
  idleFor(now = performance.now()) { return (now - this.lastActivity) / 1000; }
}

function clampZoom(z) { return Math.min(2.2, Math.max(0.45, z)); }
