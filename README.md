# Particle Engine

Up to **400,000 particles simulated entirely on the GPU** that you shape with your hands, face, mouse or finger. Built with **Three.js** (GPGPU + custom GLSL), **MediaPipe Tasks Vision** and **Vite**.

**[Live demo](https://yugrajmangate-dev.github.io/particle-engine/)**

---

## Features

- **GPGPU physics.** Position and velocity live in float textures. Spring-to-shape forces, a divergence-free flow field and interactive force fields are all computed in fragment shaders. The CPU only uploads a few uniforms per frame.
- **8 shapes, with morphs that swirl into place.** Sphere, Cube, Torus, Double Helix, Planet, Galaxy, Wave and Torus Knot. Each particle has its own stiffness, so morphs ripple instead of sliding.
- **Hand tracking.** Up to two hands, with gestures that work even when your hand is tilted, debounced so they don't flicker and smoothed with a One Euro filter.
- **Face tracking.** Uses MediaPipe blendshapes: head position drives the camera parallax, opening your mouth inflates the shape, smiling adds turbulence, and closing your eyes on purpose triggers a burst. Ordinary blinks are ignored.
- **Mouse and touch.** Stir, black hole, repel, plus wheel or pinch to zoom. You can also tap a shape in the dock.
- **Adaptive quality.** The quality tier is picked from the device, and the pixel ratio adjusts automatically to hold the frame rate.
- **Bloom and ACES tone mapping**, plus a twinkling star field.
- **Private.** Video is processed on your device. The MediaPipe runtime is bundled with the site, and only the model weights are downloaded.

---

## Controls

### Hands

| Gesture | Effect |
|---|---|
| Open palm | Push particles away |
| Fist | Black hole: pulls in everything nearby |
| Point | Gather particles at your fingertip |
| Peace sign | Next shape |
| Thumbs up | Supernova burst |
| Two open palms | Move them apart or together to stretch the shape |

### Face (optional)

| Action | Effect |
|---|---|
| Move your head | Look around the shape |
| Open mouth | Inflate |
| Smile | Turbulence |
| Close eyes ~½ s | Burst |

### Mouse / touch / keyboard

| Input | Effect |
|---|---|
| Move | Stir |
| Hold left / hold finger | Black hole |
| Hold right / Shift + hold | Repel blast |
| Wheel / pinch | Zoom |
| `1`–`8`, `←` `→` | Shapes |
| `Space` | Burst |
| `C` | Camera on / off |
| `P` | Camera preview |
| `H` | Hide interface |
| `F` | Fullscreen |
| `?` | Controls |

**Quality:** append `?q=low`, `med`, `high` or `ultra` to the URL (37k / 102k / 201k / 410k particles).

---

## Getting started

Requires Node 20.19+.

```bash
npm install
npm run dev       # dev server
npm test          # unit tests (gesture classifier, shape generators)
npm run build     # production build → dist/
```

The camera needs a secure context: `localhost` or HTTPS.

---

## Project structure

```
src/
├── main.js                  # Boot, intro / camera flow, HUD, keyboard
├── Engine.js                # Maps input to simulation parameters; frame loop; adaptive DPR
├── config.js                # Quality tiers, shapes & palettes, physics, render tuning
├── sim/
│   ├── ParticleSim.js       # GPUComputationRenderer: velocity + position shaders
│   └── shapes.js            # Seeded shape target generators (pure, tested)
├── render/
│   ├── Stage.js             # Renderer, camera, stars, bloom, screen→world mapping
│   └── ParticlePoints.js    # Point sprites that read the simulation textures
├── input/
│   ├── Vision.js            # Camera + MediaPipe hand/face landmarkers (lazy-loaded)
│   ├── gestures.js          # Gesture classifier, debounce, One Euro filter (pure, tested)
│   └── PointerInput.js      # Mouse / touch / pen
└── styles/main.css
test/                        # node:test unit tests
```

---

## Deployment

GitHub Actions runs the tests, builds, and deploys `dist/` to GitHub Pages on every push to `main`. To enable it, open **Settings → Pages → Source** and choose **GitHub Actions**.

---

## License

MIT. See [LICENSE](LICENSE).
