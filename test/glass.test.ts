// How a glass pane bends what's behind it (src/lib/glass.ts): hard at the rim, toward the middle, not at all inside.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bend } from "../src/lib/glass.ts";

const W = 200, H = 100, R = 20, RIM = 30, at = (x: number, y: number) => bend(x, y, W, H, R, RIM);

test("the middle of a pane is flat and frosted, the rim is clear", () => {
  const [x, y, frost] = at(100, 50);
  assert.ok(Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9);
  assert.equal(frost, 1);
  assert.equal(at(0.5, 50)[2], 0);
});

test("every edge looks inward, the same amount on both sides", () => {
  assert.ok(at(1, 50)[0] > 0.8 && at(199, 50)[0] < -0.8, "left looks right, right looks left");
  assert.ok(at(100, 1)[1] > 0.8 && at(100, 99)[1] < -0.8, "top looks down, bottom looks up");
  assert.equal(at(1, 50)[0], -at(199, 50)[0]);
  assert.equal(at(100, 1)[1], -at(100, 99)[1]);
});

test("it eases off from the rim, and stays in range everywhere", () => {
  assert.ok(at(1, 50)[0] > at(10, 50)[0] && at(10, 50)[0] > at(25, 50)[0]);
  for (let x = 0.5; x < W; x += 7) for (let y = 0.5; y < H; y += 7) {
    const [a, b, m] = at(x, y);
    assert.ok(Math.abs(a) <= 1 && Math.abs(b) <= 1 && m >= 0 && m <= 1, `${x},${y}`);
  }
});
