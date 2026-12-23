import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { wayToAir } from "../src/bot/breath.js";

// A flooded tunnel (y = 0, x from 0 to 5) under a stone ceiling, with a shaft up to the air at x = 5.
const world = (p) => {
  const water = (p.z === 0 && p.y === 0 && p.x >= 0 && p.x <= 5) || (p.x === 5 && p.z === 0 && p.y > 0 && p.y <= 2);
  if (water) return { name: "water", boundingBox: "empty" };
  return p.x === 5 && p.z === 0 && p.y > 2 ? { name: "air", boundingBox: "empty" } : { name: "stone", boundingBox: "block" };
};

test("under a ceiling, the way to the air goes along the water, not into the rock", () => {
  const way = wayToAir(world, new Vec3(0, 0, 0));
  assert.equal(way.length, 8);
  assert.deepEqual([way.at(-1).x, way.at(-1).y], [5, 2]);
});

test("no air anywhere: says so instead of looking forever", () => {
  assert.equal(
    wayToAir(() => ({ name: "water", boundingBox: "empty" }), new Vec3(0, 0, 0)),
    null,
  );
});
