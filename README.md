# Particle Engine

Up to **400,000 particles simulated entirely on the GPU** that you shape with your hands, face, voice, music, mouse or finger, and that can **become you**. Built with **Three.js** (GPGPU + custom GLSL), **MediaPipe Tasks Vision**, **Web Audio** and **Vite**.

**[Live demo](https://yugrajmangate-dev.github.io/particle-engine/)**

---

## Highlights

- **You (mirror mode, key `9`).** The particles rebuild your face and hands from the camera as a live 3D hologram. Every particle is pinned to a triangle of MediaPipe's 478-point face mesh (more than 850 triangles are recovered from its edge list) or to a finger bone, using barycentric coordinates. Your expression, blinks and head turns therefore move the cloud itself. Eyes, lips, brows and irises are drawn as glowing contours. Particles reserved for your hands wait above your head as a halo and fly into your hands when you raise them. A thumbs up (or `Space`) shatters you, and you reassemble. Pinch and move to turn your hologram around.
- **Write in particles (`T` or `0`).** Type a word and the cloud spells it, with glowing edges. Share it as a link: `?text=HELLO`.
- **Music.** Use the microphone, or drop a song onto the page. A 64-band spectrum ripples through the shape from bottom to top, beats fire small bursts and bloom pulses, and highs make the cloud sparkle.
- **Grab and spin.** Pinch with your hand, or drag with a mouse or finger. The shape keeps spinning with momentum, then settles back.
- **Record and share.** Press `R` to record a clip of up to 20 s (with the song, if one is playing) or `S` to save a snapshot. Both are watermarked with the site's address.

## Features

- **GPGPU physics.** Position and velocity live in float textures. Spring-to-shape forces, a divergence-free flow field and interactive force fields are all computed in fragment shaders. The CPU only uploads a few uniforms per frame.
- **8 shapes, with morphs that swirl into place.** Sphere, Cube, Torus, Double Helix, Planet, Galaxy, Wave and Torus Knot. Each particle has its own stiffness, so morphs ripple instead of sliding.
- **Hand tracking.** Up to two hands, with gestures that work even when your hand is tilted, debounced so they don't flicker and smoothed with a One Euro filter.
- **Face tracking.** Uses MediaPipe blendshapes: head position drives the camera parallax, opening your mouth inflates the shape, smiling adds turbulence, and closing your eyes on purpose triggers a burst. Ordinary blinks are ignored.
- **Mouse and touch.** Stir, black hole, repel, plus wheel or pinch to zoom. You can also tap a shape in the dock.
- **Adaptive quality.** The quality tier is picked from the device, and the pixel ratio adjusts automatically to hold the frame rate.
- **Cinematic rendering.** Motion trails, depth of field on the point sprites, bloom with ACES tone mapping, and an emphasis channel that makes edges, contours and fingertips glow.
- **Private.** Video and audio are processed on your device and never uploaded. The MediaPipe runtime is bundled with the site, and only the model weights are downloaded.

---

## Controls

### Hands

| Gesture | Effect |
|---|---|
| Open palm | Push particles away |
| Fist | Black hole: pulls in everything nearby |
| Point | Gather particles at your fingertip |
| Pinch and move | Grab and spin the shape |
| Peace sign | Next shape |
| Thumbs up | Supernova burst |
| Two open palms | Move them apart or together to stretch the shape |

### You (mirror mode)

| Action | Effect |
|---|---|
| Look at the camera | Particles rebuild your face in 3D |
| Raise your hands | The halo flies into them |
| Thumbs up | Shatter yourself; you reassemble |
| Pinch and move | Turn your hologram around |

### Face (other modes)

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
| Drag | Spin the shape (keeps momentum) |
| Press and hold, then drag | Black hole |
| Hold right / Shift + hold | Repel blast |
| Wheel / pinch | Zoom |
| `1`–`8`, `←` `→` | Shapes |
| `9` | You (mirror mode) |
| `0` / `T` | Write in particles |
| `M` | Music |
| `R` | Record a clip |
| `S` | Snapshot |
| `Space` | Burst |
| `C` | Camera on / off |
| `P` | Camera preview |
| `H` | Hide interface |
| `F` | Fullscreen |
| `?` | Controls |

**URL options:** `?q=low`, `med`, `high` or `ultra` sets quality (37k / 102k / 201k / 410k particles). `?text=HELLO` opens with a word written in particles.

---

## Getting started

Requires Node 20.19+.

```bash
npm install
npm run dev       # dev server
npm test          # unit tests: gestures (incl. real-photo landmarks), shapes, text, face topology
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
│   ├── shapes.js            # Seeded shape target generators (pure, tested)
│   ├── textShape.js         # Text → particle targets (pure sampler, tested)
│   ├── avatarTopology.js    # Face-mesh triangles, particle → landmark bindings (pure, tested)
│   └── Avatar.js            # Live landmark texture, smoothing, presence for mirror mode
├── audio/
│   └── AudioReactive.js     # Mic / song → 64 log bands, AGC, beat detection
├── capture/
│   └── Recorder.js          # Canvas + audio → MP4/WebM clips, PNG snapshots
├── render/
│   ├── Stage.js             # Renderer, camera, stars, bloom, screen→world mapping
│   └── ParticlePoints.js    # Point sprites that read the simulation textures
├── input/
│   ├── Vision.js            # Camera + MediaPipe hand/face landmarkers (lazy-loaded)
│   ├── gestures.js          # Gesture classifier (incl. pinch), debounce, One Euro filter (pure, tested)
│   └── PointerInput.js      # Mouse / touch / pen
└── styles/main.css
test/                        # node:test unit tests
└── fixtures/hands.json      # Real MediaPipe landmarks from photos, for gesture tests
```

---

## Deployment

GitHub Actions runs the tests, builds, and deploys `dist/` to GitHub Pages on every push to `main`. To enable it, open **Settings → Pages → Source** and choose **GitHub Actions**.

---

## License

MIT. See [LICENSE](LICENSE).
