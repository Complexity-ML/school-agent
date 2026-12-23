import assert from "node:assert/strict";
import { test } from "node:test";
import { Vec3 } from "vec3";
import { soundBelow } from "../src/bot/shaft.js";

const stone = { name: "stone", boundingBox: "block", diggable: true };
const air = { name: "air", boundingBox: "empty" };
const world =
  (changes = {}) =>
  (p) =>
    changes[`${p.x},${p.y},${p.z}`] ?? (p.y < 64 ? stone : air);
const feet = new Vec3(0, 64, 0);
const hole = (depth) => Object.fromEntries(Array.from({ length: depth }, (_, i) => [`0,${62 - i},0`, air]));

test("digs down in solid ground and over a small drop, never over a cave", () => {
  assert.equal(soundBelow(world(), feet), true);
  assert.equal(soundBelow(world(hole(2)), feet), true);
  assert.equal(soundBelow(world(hole(10)), feet), false);
});

test("never next to lava or water, nor through bedrock", () => {
  assert.equal(soundBelow(world({ "1,63,0": { name: "lava", boundingBox: "empty" } }), feet), false);
  assert.equal(soundBelow(world({ "0,62,0": { name: "water", boundingBox: "empty" } }), feet), false);
  assert.equal(soundBelow(world({ "0,63,0": { ...stone, name: "bedrock", diggable: false } }), feet), false);
});
