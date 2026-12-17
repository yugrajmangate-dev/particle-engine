/**
 * Mouse / touch / pen input via Pointer Events.
 *
 * hover          → gentle stir around the cursor
 * hold (left)    → black hole
 * hold (right)   → repel blast
 * wheel / pinch  → zoom
 */

export class PointerInput {
  /** @param {HTMLElement} el surface receiving events (the canvas) */
  constructor(el) {
    this.el = el;
    this.present = false;
    this.x = 0.5;
    this.y = 0.5;
    this.mode = 'hover';   // 'hover' | 'vortex' | 'repel'
    this.lastActivity = -Infinity;
    this.zoom = 1;
    this._touches = new Map();
    this._pinchDist = 0;

    el.style.touchAction = 'none';
    el.addEventListener('pointermove', (e) => this._move(e));
    el.addEventListener('pointerdown', (e) => this._down(e));
    window.addEventListener('pointerup', (e) => this._up(e));
    window.addEventListener('pointercancel', (e) => this._up(e));
    el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') this.present = false; });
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
    this._setPos(e);
    this.present = true;
    this._touch();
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
    this.mode = e.button === 2 || e.shiftKey ? 'repel' : 'vortex';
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

  /** Seconds since the last pointer interaction. */
  idleFor(now = performance.now()) { return (now - this.lastActivity) / 1000; }
}

function clampZoom(z) { return Math.min(2.2, Math.max(0.45, z)); }
