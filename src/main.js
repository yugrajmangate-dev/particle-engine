/**
 * Particle Engine — bootstrap and UI wiring.
 */

import './styles/main.css';
import { Engine } from './Engine.js';
import { Recorder } from './capture/Recorder.js';
import { SHAPES, SPECIAL, QUALITY_TIERS, pickQuality } from './config.js';

const $ = (s) => document.querySelector(s);
const fmt = new Intl.NumberFormat('en-US');
const params = new URLSearchParams(location.search);

const GESTURE_LABEL = {
  OPEN: 'OPEN · PUSH', FIST: 'FIST · BLACK HOLE', POINT: 'POINT · GATHER', PINCH: 'PINCH · SPIN',
  PEACE: 'PEACE · NEXT', THUMB_UP: 'THUMB · BURST', NONE: 'TRACKING',
};
// In mirror mode hands are drawn, not used as force fields: only pinch and thumbs up act.
const MIRROR_LABEL = {
  OPEN: 'OPEN', FIST: 'FIST', POINT: 'POINT', PINCH: 'PINCH · TURN',
  PEACE: 'PEACE', THUMB_UP: 'THUMB · SHATTER', NONE: 'TRACKING',
};

/* ── Toast ── */
let toastTimer = 0;
function toast(msg, ms = 1800) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

/* ── Boot ── */
let engine;
const quality = pickQuality();
const recorder = new Recorder();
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
  engine.stage.onAfterRender = (canvas) => recorder.frame(canvas);
  buildDock();
  bindKeys();
  bindIntro();
  bindHudButtons();
  bindMusic();
  bindText();
  bindRecorder();
  engine.on((type, data) => {
    if (type === 'shape') {
      syncDock();
      if (data.source === 'gesture') toast(`✌ ${data.shape.label}`);
    }
  });
  setInterval(updateHud, 100);
  requestAnimationFrame(drawSpectrum);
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

const inExperience = () => $('#intro').classList.contains('leaving');

function enterExperience() {
  if (inExperience()) return;
  $('#intro').classList.add('leaving');
  $('#hud').hidden = false;
  // A shared message link: ?text=Happy%20birthday
  const msg = params.get('text');
  if (msg) engine.setText(msg, 'link');
}

function bindIntro() {
  $('#btn-camera').addEventListener('click', () => startCamera());
  $('#btn-pointer').addEventListener('click', () => {
    setInputBadge(false);
    enterExperience();
  });
}

let vision = null;
let cameraStarting = null;

/**
 * Ask for the camera (inside the click gesture), then load models.
 * @param {{ face?: boolean }} [opts] force face tracking on (mirror mode)
 * @returns {Promise<boolean>} whether the camera is running
 */
function startCamera(opts = {}) {
  cameraStarting ??= doStartCamera(opts).finally(() => { cameraStarting = null; });
  return cameraStarting;
}

async function doStartCamera({ face } = {}) {
  const btn = $('#btn-camera');
  $('#intro-error').hidden = true;
  btn.disabled = true;
  const wantFace = face ?? $('#opt-face').checked;

  let stream;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('Camera API unavailable (page must be served over HTTPS).'), { name: 'NotSupportedError' });
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user', frameRate: { ideal: 30 } },
      audio: false,
    });
  } catch (err) {
    const name = err?.name ?? '';
    let msg = `Camera error: ${err?.message ?? err}`;
    if (name === 'NotAllowedError') msg = 'Camera permission was denied.\nAllow camera access from the icon in your address bar, then try again — or use mouse / touch.';
    else if (name === 'NotFoundError' || name === 'OverconstrainedError') msg = 'No camera was found. You can still play with mouse / touch.';
    else if (name === 'NotReadableError') msg = 'The camera is in use by another app. Close it and try again.';
    if (inExperience()) toast(msg.split('\n')[0], 3500); else showError(msg);
    btn.disabled = false;
    return false;
  }

  const intro = !inExperience();
  try {
    if (intro) $('#intro-actions').hidden = true;
    else toast(wantFace ? 'Loading hand + face tracking…' : 'Loading hand tracking…', 6000);
    const { Vision } = await import('./input/Vision.js');
    if (!vision) {
      vision = new Vision();
      await vision.load(intro ? progress : null, { face: wantFace });
      vision.setPreview($('#preview'));
    } else if (wantFace && !vision.face.enabled) {
      await vision.enableFace();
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
    return true;
  } catch (err) {
    console.error(err);
    stream.getTracks().forEach((t) => t.stop());
    $('#intro-actions').hidden = false;
    $('#intro-progress').hidden = true;
    const msg = `Couldn’t load the tracking models: ${err?.message ?? err}\nCheck your connection and try again, or use mouse / touch.`;
    if (intro) showError(msg); else toast('Camera failed — see console', 3000);
    return false;
  } finally {
    btn.disabled = false;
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

/* ── Mirror mode ── */

async function enterAvatar() {
  if (!vision?.active) {
    toast('Turning on the camera…', 4000);
    if (!(await startCamera({ face: true }))) return;
  } else if (!vision.face.enabled) {
    toast('Loading face tracking…', 4000);
    await vision.enableFace();
    $('#face-panel').hidden = false;
    $('#preview-info').textContent = `${vision.delegate} · HANDS + FACE`;
  }
  engine.setAvatar();
  toast('Look at the camera — raise your hands', 3200);
}

/* ── Dock ── */

function buildDock() {
  const dock = $('#dock');
  const add = (label, key, onClick, special = false, palette = null) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `${label}<small>${key}</small>`;
    b.title = `${label} (${key})`;
    if (special) b.classList.add('special');
    if (palette) { b.style.setProperty('--sa', palette.a); b.style.setProperty('--sb', palette.b); }
    b.addEventListener('click', onClick);
    dock.appendChild(b);
    return b;
  };
  SHAPES.forEach((s, i) => add(s.label, i + 1, () => engine.setShape(i), false, s.palette));
  const sep = document.createElement('span');
  sep.className = 'dock-sep';
  dock.appendChild(sep);
  add('You', 9, enterAvatar, true, SPECIAL.AVATAR.palette).dataset.mode = 'avatar';
  add('Aa', 'T', openText, true, SPECIAL.TEXT.palette).dataset.mode = 'text';
  syncDock();
}

function syncDock() {
  const buttons = [...$('#dock').querySelectorAll('button')];
  buttons.forEach((b, i) => {
    const on = b.dataset.mode ? b.dataset.mode === engine.mode : engine.mode === 'shape' && i === engine.shapeIndex;
    b.setAttribute('aria-pressed', String(on));
    if (on) b.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  });
}

/* ── Popovers ── */

function closePops(except) {
  for (const id of ['#music-pop', '#text-pop']) if (id !== except) $(id).hidden = true;
  $('#btn-music').setAttribute('aria-expanded', String(except === '#music-pop' && !$('#music-pop').hidden));
}

document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.pop, #btn-music, #dock')) closePops();
});

/* ── Text ── */

function openText() {
  closePops('#text-pop');
  const pop = $('#text-pop');
  pop.hidden = false;
  const input = $('#text-input');
  if (engine.mode === 'text') input.value = engine.text;
  $('#text-copy').hidden = engine.mode !== 'text';
  input.focus();
  input.select();
}

function bindText() {
  $('#text-pop').addEventListener('submit', async (e) => {
    e.preventDefault();
    const value = $('#text-input').value;
    if (!value.trim()) return;
    if (await engine.setText(value)) {
      const url = new URL(location.href);
      url.searchParams.set('text', engine.text);
      history.replaceState(null, '', url);
      $('#text-copy').hidden = false;
      $('#text-pop').hidden = true;
    }
  });
  $('#text-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      toast('Link copied — send it to someone');
    } catch {
      toast('Copy the address bar to share');
    }
  });
}

/* ── Music ── */

function bindMusic() {
  const audio = engine.audio;
  const refresh = () => {
    $('#btn-music').classList.toggle('music-on', audio.active);
    $('#music-stop').hidden = !audio.active;
    $('#stat-music').hidden = !audio.active;
    $('#music-name').textContent = audio.active ? `♪ ${audio.trackName}`.toUpperCase() : '';
  };
  const run = async (fn, okMsg) => {
    closePops();
    try { await fn(); toast(okMsg); } catch (err) {
      console.error(err);
      toast(err?.name === 'NotAllowedError' ? 'Microphone permission was denied' : `Audio error: ${err?.message ?? err}`, 3500);
    }
    refresh();
  };
  const playFile = (file) => run(() => audio.useFile(file), `♪ ${file.name.replace(/\.[^.]+$/, '')}`);

  $('#btn-music').addEventListener('click', () => {
    const pop = $('#music-pop');
    const opening = pop.hidden;
    closePops(opening ? '#music-pop' : undefined);
    pop.hidden = !opening;
    $('#btn-music').setAttribute('aria-expanded', String(opening));
  });
  $('#music-mic').addEventListener('click', () => run(() => audio.useMic(), 'Listening — play some music'));
  $('#music-file').addEventListener('click', () => $('#music-input').click());
  $('#music-input').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) playFile(f);
    e.target.value = '';
  });
  $('#music-stop').addEventListener('click', () => { closePops(); audio.stop(); refresh(); toast('Music off'); });

  // Drag & drop a song anywhere.
  let depth = 0;
  const hasFile = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (hasFile(e)) { depth++; document.body.classList.add('dropping'); } });
  window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dropping'); } });
  window.addEventListener('dragover', (e) => { if (hasFile(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('dropping');
    const f = [...(e.dataTransfer?.files ?? [])].find((x) => x.type.startsWith('audio/'));
    if (f) playFile(f); else toast('That isn’t an audio file');
  });
}

function drawSpectrum() {
  requestAnimationFrame(drawSpectrum);
  if (!engine.audio.active || $('#stat-music').hidden) return;
  const c = $('#spectrum');
  const ctx = c.getContext('2d');
  const b = engine.audio.bands;
  ctx.clearRect(0, 0, c.width, c.height);
  const n = 32;
  const w = c.width / n;
  for (let i = 0; i < n; i++) {
    const v = (b[i * 2] + b[i * 2 + 1]) / 2;
    const h = Math.max(1, v * c.height);
    ctx.fillStyle = `hsl(${330 - i * 4}, 100%, ${55 + v * 25}%)`;
    ctx.fillRect(i * w + 0.5, c.height - h, w - 1.5, h);
  }
}

/* ── Recording ── */

function bindRecorder() {
  const btn = $('#btn-rec');
  if (!Recorder.supported) {
    btn.disabled = true;
    btn.title = 'Recording is not supported in this browser';
  }
  recorder.onState = (on) => {
    btn.classList.toggle('rec-on', on);
    $('#rec-badge').hidden = !on;
    toast(on ? `Recording — up to ${recorder.maxSeconds}s` : 'Saved your clip', 1600);
  };
  btn.addEventListener('click', toggleRecording);
  $('#btn-snap').addEventListener('click', snapshot);
}

function toggleRecording() {
  if (!Recorder.supported) { toast('Recording isn’t supported in this browser'); return; }
  recorder.toggle(engine.audio.recordingStream());
}

function snapshot() {
  recorder.snapshot();
  toast('Snapshot saved');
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
  if (recorder.recording) {
    const s = Math.floor(recorder.elapsed);
    set('rec-time', `REC 0:${String(s).padStart(2, '0')}`);
  }

  if (!vision?.active) return;
  const [l, r] = vision.hands;
  const labels = engine.mode === 'avatar' ? MIRROR_LABEL : GESTURE_LABEL;
  set('t-left', l.present ? labels[l.gesture] : '—', l.present);
  set('t-right', r.present ? labels[r.gesture] : '—', r.present);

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
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) {
      if (e.key === 'Escape') closePops();
      return;
    }
    if (!inExperience()) return;
    const n = Number.parseInt(e.key, 10);
    if (n >= 1 && n <= SHAPES.length) { engine.setShape(n - 1); return; }
    if (n === 9) { enterAvatar(); return; }
    if (n === 0) { e.preventDefault(); openText(); return; }

    switch (e.key) {
      case 'ArrowRight': engine.nextShape(1); break;
      case 'ArrowLeft': engine.nextShape(-1); break;
      case ' ':
        if (document.activeElement?.tagName === 'BUTTON') return;
        e.preventDefault();
        engine.burst();
        break;
      case '?': case '/': toggleHelp(); break;
      case 'Escape': toggleHelp(false); closePops(); break;
      default:
        switch (e.key.toLowerCase()) {
          case 'h': $('#hud').classList.toggle('off'); break;
          case 'f':
            if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
            else document.exitFullscreen?.();
            break;
          case 'c': toggleCamera(); break;
          case 'p': if (vision?.active) $('#preview-wrap').hidden = !$('#preview-wrap').hidden; break;
          case 't': e.preventDefault(); openText(); break;
          case 'm': $('#btn-music').click(); break;
          case 'r': toggleRecording(); break;
          case 's': snapshot(); break;
        }
    }
  });
}
