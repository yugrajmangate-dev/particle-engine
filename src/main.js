/**
 * Particle Engine — bootstrap and UI wiring.
 */

import './styles/main.css';
import { Engine } from './Engine.js';
import { SHAPES, QUALITY_TIERS, pickQuality } from './config.js';

const $ = (s) => document.querySelector(s);
const fmt = new Intl.NumberFormat('en-US');

const GESTURE_LABEL = {
  OPEN: 'OPEN · PUSH', FIST: 'FIST · BLACK HOLE', POINT: 'POINT · GATHER',
  PEACE: 'PEACE · NEXT', THUMB_UP: 'THUMB · BURST', NONE: 'TRACKING',
};

/* ── Toast ── */
let toastTimer = 0;
function toast(msg, ms = 1600) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

/* ── Boot ── */
let engine;
const quality = pickQuality();
try {
  engine = new Engine($('#scene'), quality);
} catch (err) {
  console.error(err);
  $('#intro-actions').hidden = true;
  showError('Your browser or GPU can’t run this (WebGL2 with float textures is required).\n' + (err?.message ?? ''));
}

if (engine) {
  $('#intro-count').textContent = fmt.format(engine.particleCount);
  // Face tracking roughly doubles inference cost; default it off on weak devices.
  if (quality === 'low') $('#opt-face').checked = false;
  buildDock();
  bindKeys();
  bindIntro();
  bindHudButtons();
  engine.on((type, data) => {
    if (type === 'shape') {
      syncDock();
      if (data.source === 'gesture') toast(`✌ ${data.shape.label}`);
    }
  });
  setInterval(updateHud, 100);
}

/* ── Intro / camera ── */

function showError(msg) {
  const el = $('#intro-error');
  el.textContent = msg;
  el.hidden = false;
}

function progress(msg, pct) {
  $('#intro-progress').hidden = false;
  $('#progress-text').textContent = msg;
  $('#progress-fill').style.width = `${pct}%`;
}

function enterExperience() {
  $('#intro').classList.add('leaving');
  $('#hud').hidden = false;
  engine.stage.renderer.domElement.focus?.();
}

function bindIntro() {
  $('#btn-camera').addEventListener('click', () => startCamera());
  $('#btn-pointer').addEventListener('click', () => {
    setInputBadge(false);
    enterExperience();
  });
}

let vision = null;
let cameraStarting = false;

/** Ask for the camera (inside the click gesture), then load models. */
async function startCamera() {
  if (cameraStarting) return;
  cameraStarting = true;
  const btn = $('#btn-camera');
  $('#intro-error').hidden = true;
  btn.disabled = true;

  let stream;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('Camera API unavailable (page must be served over HTTPS).'), { name: 'NotSupportedError' });
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user', frameRate: { ideal: 30 } },
      audio: false,
    });
  } catch (err) {
    const name = err?.name ?? '';
    if (name === 'NotAllowedError') showError('Camera permission was denied.\nAllow camera access from the icon in your address bar, then try again — or use mouse / touch.');
    else if (name === 'NotFoundError' || name === 'OverconstrainedError') showError('No camera was found. You can still play with mouse / touch.');
    else if (name === 'NotReadableError') showError('The camera is in use by another app. Close it and try again.');
    else showError(`Camera error: ${err?.message ?? err}`);
    btn.disabled = false;
    cameraStarting = false;
    return;
  }

  const intro = !$('#intro').classList.contains('leaving');
  try {
    if (intro) $('#intro-actions').hidden = true;
    else toast('Loading hand tracking…', 4000);
    const { Vision } = await import('./input/Vision.js');
    if (!vision) {
      vision = new Vision();
      await vision.load(intro ? progress : null, { face: $('#opt-face').checked });
      vision.setPreview($('#preview'));
    }
    await vision.start(stream);
    engine.attachVision(vision);
    if (intro) progress('Ready', 100);
    setInputBadge(true);
    $('#telemetry').hidden = false;
    $('#face-panel').hidden = !vision.face.enabled;
    $('#preview-wrap').hidden = false;
    $('#preview-info').textContent = `${vision.delegate} · ${vision.face.enabled ? 'HANDS + FACE' : 'HANDS'}`;
    setTimeout(enterExperience, intro ? 350 : 0);
    if (!intro) toast('Camera on');
  } catch (err) {
    console.error(err);
    stream.getTracks().forEach((t) => t.stop());
    $('#intro-actions').hidden = false;
    $('#intro-progress').hidden = true;
    const msg = `Couldn’t load the tracking models: ${err?.message ?? err}\nCheck your connection and try again, or use mouse / touch.`;
    if (intro) showError(msg); else toast('Camera failed — see console', 3000);
  } finally {
    btn.disabled = false;
    cameraStarting = false;
  }
}

function stopCamera() {
  vision?.stop();
  setInputBadge(false);
  $('#telemetry').hidden = true;
  $('#preview-wrap').hidden = true;
  toast('Camera off');
}

function toggleCamera() {
  if (vision?.active) stopCamera();
  else startCamera();
}

function setInputBadge(camera) {
  $('#input-badge').classList.toggle('camera', camera);
  $('#input-text').textContent = camera ? 'CAMERA AI' : 'MOUSE / TOUCH';
  $('#btn-cam-toggle').classList.toggle('on', camera);
}

/* ── Dock ── */

function buildDock() {
  const dock = $('#dock');
  SHAPES.forEach((s, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `${s.label}<small>${i + 1}</small>`;
    b.title = `${s.label} (${i + 1})`;
    b.style.setProperty('--sa', s.palette.a);
    b.style.setProperty('--sb', s.palette.b);
    b.addEventListener('click', () => engine.setShape(i));
    dock.appendChild(b);
  });
  syncDock();
}

function syncDock() {
  [...$('#dock').children].forEach((b, i) => {
    b.setAttribute('aria-pressed', String(i === engine.shapeIndex));
    if (i === engine.shapeIndex) b.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  });
}

/* ── HUD ── */

function bindHudButtons() {
  $('#btn-burst').addEventListener('click', () => engine.burst());
  $('#btn-cam-toggle').addEventListener('click', toggleCamera);
  $('#btn-help').addEventListener('click', () => toggleHelp(true));
  $('#help-close').addEventListener('click', () => toggleHelp(false));
  $('#help').addEventListener('click', (e) => { if (e.target === e.currentTarget) toggleHelp(false); });
}

function toggleHelp(show) {
  const h = $('#help');
  h.hidden = show === undefined ? !h.hidden : !show;
  if (!h.hidden) $('#help-close').focus();
}

const last = {};
function set(id, text, hot = false) {
  const key = id + text + hot;
  if (last[id] === key) return;
  last[id] = key;
  const el = document.getElementById(id);
  el.textContent = text;
  el.classList.toggle('hot', hot);
}

function updateHud() {
  set('stat-fps', String(engine.fps));
  set('stat-count', fmt.format(engine.particleCount));
  set('stat-quality', `${QUALITY_TIERS[quality].label} ${engine.stage.pixelRatio.toFixed(2).replace(/\.?0+$/, '')}x`);

  if (!vision?.active) return;
  const [l, r] = vision.hands;
  set('t-left', l.present ? GESTURE_LABEL[l.gesture] : '—', l.present);
  set('t-right', r.present ? GESTURE_LABEL[r.gesture] : '—', r.present);

  const f = vision.face;
  if (f.enabled) {
    if (f.present) {
      const dir = (v, neg, pos) => (v < -0.25 ? neg : v > 0.25 ? pos : '');
      set('t-head', [dir(f.headY, 'DOWN', 'UP'), dir(f.headX, 'LEFT', 'RIGHT')].filter(Boolean).join(' ') || 'CENTER');
      set('t-eyes', f.blink > 0.55 ? 'CLOSED' : 'OPEN', f.blink > 0.55);
    } else {
      set('t-head', 'NO FACE');
      set('t-eyes', '—');
    }
    $('#t-jaw').style.width = `${Math.round((f.present ? f.jaw : 0) * 100)}%`;
    $('#t-smile').style.width = `${Math.round((f.present ? f.smile : 0) * 100)}%`;
  }
}

/* ── Keyboard ── */

function bindKeys() {
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
    const n = Number.parseInt(e.key, 10);
    if (n >= 1 && n <= SHAPES.length) { engine.setShape(n - 1); return; }

    switch (e.key) {
      case 'ArrowRight': engine.nextShape(1); break;
      case 'ArrowLeft': engine.nextShape(-1); break;
      case ' ':
        if (document.activeElement?.tagName === 'BUTTON') return;
        e.preventDefault();
        engine.burst();
        break;
      case '?': case '/': toggleHelp(); break;
      case 'Escape': toggleHelp(false); break;
      default:
        switch (e.key.toLowerCase()) {
          case 'h': $('#hud').classList.toggle('off'); break;
          case 'f':
            if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
            else document.exitFullscreen?.();
            break;
          case 'c': if ($('#intro').classList.contains('leaving')) toggleCamera(); break;
          case 'p': if (vision?.active) $('#preview-wrap').hidden = !$('#preview-wrap').hidden; break;
        }
    }
  });
}
