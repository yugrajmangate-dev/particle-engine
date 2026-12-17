import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateShape, SHAPE_IDS } from '../src/sim/shapes.js';
import { SHAPES } from '../src/config.js';

test('config and generators list the same shapes', () => {
  assert.deepEqual(SHAPES.map((s) => s.id), SHAPE_IDS);
});

for (const id of SHAPE_IDS) {
  test(`${id}: finite, bounded, deterministic, emphasis in 0..1`, () => {
    const n = 4096;
    const a = generateShape(id, n);
    assert.equal(a.length, n * 4);
    let maxR = 0;
    for (let i = 0; i < n; i++) {
      const x = a[i * 4], y = a[i * 4 + 1], z = a[i * 4 + 2];
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), `NaN at ${i}`);
      maxR = Math.max(maxR, Math.hypot(x, y, z));
      assert.ok(a[i * 4 + 3] >= 0 && a[i * 4 + 3] <= 1, 'emphasis out of range');
    }
    assert.ok(maxR < 30, `radius ${maxR}`);
    assert.ok(maxR > 5, `collapsed: ${maxR}`);
    assert.deepEqual(generateShape(id, n), a);
  });
}
