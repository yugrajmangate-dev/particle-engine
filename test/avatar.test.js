import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FaceLandmarker, HandLandmarker } from '@mediapipe/tasks-vision';
import {
  faceTrianglesFromEdges, buildAvatarBindings, LANDMARK_TEXELS, POOLS,
} from '../src/sim/avatarTopology.js';

const pairs = (conns) => conns.map(({ start, end }) => [start, end]);

test('face triangles recovered from the tesselation edge list', () => {
  const tris = faceTrianglesFromEdges(FaceLandmarker.FACE_LANDMARKS_TESSELATION);
  assert.equal(tris.length % 3, 0);
  assert.ok(tris.length / 3 > 800, `only ${tris.length / 3} triangles`);
  for (const v of tris) assert.ok(v < 468);
});

test('bindings: valid indices, pools and barycentrics', () => {
  const topo = {
    faceTris: faceTrianglesFromEdges(FaceLandmarker.FACE_LANDMARKS_TESSELATION),
    contours: pairs(FaceLandmarker.FACE_LANDMARKS_LIPS),
    irises: [[468, 469, 470], [473, 474, 475]],
    handBones: pairs(HandLandmarker.HAND_CONNECTIONS),
  };
  const n = 10000;
  const { bindA, bindB } = buildAvatarBindings(n, topo);
  const pools = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    for (let k = 0; k < 3; k++) {
      assert.ok(Number.isInteger(bindA[o + k]) && bindA[o + k] >= 0 && bindA[o + k] < LANDMARK_TEXELS);
    }
    const pool = bindA[o + 3];
    pools[pool]++;
    // face particles use face landmarks, hand particles their own slot
    if (pool === 0) assert.ok(bindA[o] < 478);
    else assert.ok(bindA[o] >= 478 + (pool - 1) * 21 && bindA[o] < 478 + pool * 21);
    const u = bindB[o], v = bindB[o + 1];
    if (bindA[o] === 468 || bindA[o] === 473) {
      // iris: point on / inside a unit circle around the center
      assert.ok(u * u + v * v <= 1 + 1e-6, `iris ${u},${v}`);
    } else {
      assert.ok(u >= 0 && v >= 0 && u + v <= 1 + 1e-6, `bary ${u},${v}`);
    }
  }
  assert.equal(pools[0], Math.round(n * POOLS.faceSurface) + Math.round(n * (POOLS.faceContour + POOLS.iris)));
  assert.ok(Math.abs(pools[1] - pools[2]) <= 1);
});
