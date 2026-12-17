/**
 * Stage — renderer, camera, background and post-processing.
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { AfterimagePass } from 'three/examples/jsm/postprocessing/AfterimagePass.js';
import { RENDER } from '../config.js';

const starVS = /* glsl */ `
  attribute float aSeed;
  uniform float uTime;
  uniform float uScale;
  varying float vA;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    vA = 0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * (0.4 + aSeed) + aSeed * 50.0));
    gl_PointSize = (1.0 + aSeed * 1.8) * uScale;
  }
`;
const starFS = /* glsl */ `
  varying float vA;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float a = smoothstep(0.25, 0.0, dot(c, c));
    gl_FragColor = vec4(vec3(0.55, 0.62, 0.85), a * vA * 0.55);
  }
`;

export class Stage {
  /**
   * @param {HTMLElement} container
   * @param {{ trails?: boolean }} [opts] trails cost two full-screen passes; off on weak devices
   */
  constructor(container, { trails = true } = {}) {
    const renderer = new THREE.WebGLRenderer({
      antialias: false,           // points + bloom: MSAA buys nothing here
      powerPreference: 'high-performance',
      stencil: false,
    });
    if (!renderer.capabilities.isWebGL2) throw new Error('WebGL2 is required');
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x02030a);

    this.camera = new THREE.PerspectiveCamera(RENDER.fov, 1, 0.1, 500);
    this.camera.position.set(0, 0, RENDER.cameraZ);
    this.zoom = 1;
    this._parallax = new THREE.Vector2();
    this._parallaxTarget = new THREE.Vector2();

    this._createStars();

    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // Motion trails: previous frames fade out behind fast-moving particles.
    if (trails) {
      this.afterimage = new AfterimagePass(0);
      this.composer.addPass(this.afterimage);
    }
    this.trail = 0;
    this.bloomBoost = 0;
    /** Called right after each frame is drawn (recording, snapshots). */
    this.onAfterRender = null;
    const b = RENDER.bloom;
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), b.strength, b.radius, b.threshold);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.pixelRatio = this.maxPixelRatio;
    this.resize();
    window.addEventListener('resize', () => this.resize());

    this._ray = new THREE.Ray();
    this._plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    this._ndc = new THREE.Vector3();
  }

  _createStars() {
    const n = 3000;
    const pos = new Float32Array(n * 3);
    const seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // shell between r=90 and r=200 so stars never sit inside the effect
      const r = 90 + Math.random() * 110;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      pos[i * 3]     = r * Math.sin(ph) * Math.cos(th);
      pos[i * 3 + 1] = r * Math.cos(ph);
      pos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.starMaterial = new THREE.ShaderMaterial({
      vertexShader: starVS,
      fragmentShader: starFS,
      uniforms: { uTime: { value: 0 }, uScale: { value: 1 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.stars = new THREE.Points(geo, this.starMaterial);
    this.scene.add(this.stars);
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.width = w;
    this.height = h;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    // Widen the vertical FOV on narrow (portrait) screens so a shape of
    // radius FIT still fits horizontally.
    const FIT = 22;
    const fitFov = THREE.MathUtils.radToDeg(2 * Math.atan(FIT / (RENDER.cameraZ * (w / h))));
    this.camera.fov = Math.min(100, Math.max(RENDER.fov, fitFov));
    this.camera.updateProjectionMatrix();
    this.starMaterial.uniforms.uScale.value = this.pixelRatio;
  }

  setPixelRatio(pr) {
    if (Math.abs(pr - this.pixelRatio) < 0.01) return;
    this.pixelRatio = pr;
    this.resize();
  }

  /** Drawing-buffer height in pixels, for point sizing. */
  get viewportHeight() { return this.height * this.pixelRatio; }

  /** @param {number} x -1..1 @param {number} y -1..1 */
  setParallax(x, y) { this._parallaxTarget.set(x, y); }

  /**
   * Intersect a ray through normalized screen coords (0..1, y down) with the
   * z=0 plane, so hands and pointer act where they appear on screen.
   */
  screenToWorld(sx, sy, out) {
    this._ndc.set(sx * 2 - 1, -(sy * 2 - 1), 0.5).unproject(this.camera);
    this._ray.origin.copy(this.camera.position);
    this._ray.direction.copy(this._ndc).sub(this.camera.position).normalize();
    return this._ray.intersectPlane(this._plane, out) ?? out.set(0, 0, 0);
  }

  update(dt, time) {
    const k = 1 - Math.exp(-dt * 2.5);
    this._parallax.lerp(this._parallaxTarget, k);
    const z = RENDER.cameraZ * this.zoom;
    this.camera.position.set(this._parallax.x * 14, this._parallax.y * 9, z);
    this.camera.lookAt(0, 0, 0);
    this.stars.rotation.y = time * 0.004;
    this.starMaterial.uniforms.uTime.value = time;
  }

  /** Distance from the camera to the scene's center: the plane kept in focus. */
  get focusDistance() { return this.camera.position.length(); }

  render() {
    if (this.afterimage) this.afterimage.damp = this.trail * RENDER.trails;
    this.bloom.strength = RENDER.bloom.strength + this.bloomBoost;
    this.composer.render();
    this.onAfterRender?.(this.renderer.domElement);
  }
}
