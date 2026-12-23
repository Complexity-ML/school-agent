import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { ceiling, surface, wayToAir } from "../src/bot/breath.js";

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

test("closed in under water, it sees only the ceiling right over its head", () => {
  const pocket = (p) => (p.y <= 2 ? { name: "water", boundingBox: "empty", position: p } : { name: "stone", boundingBox: "block", position: p });
  assert.equal(ceiling(pocket, new Vec3(0, 0, 0)).position.y, 3);
  assert.equal(
    ceiling(() => ({ name: "water", boundingBox: "empty" }), new Vec3(0, 0, 0)),
    null,
  );
});

test("half under the edge of a tunnel, it moves to the open column before going up", async () => {
  // A lake (z >= 0) up to y = 5, and rock beside it: the body, at z = 0.02, is still half under that rock.
  const at = new Vec3(0.5, 0.2, 0.02);
  const keys = {};
  let yaw = 0;
  const bot = {
    oxygenLevel: 20,
    entity: { position: at, isInWater: true },
    blockAt: (p) => (Math.floor(p.z) < 0 ? { name: "stone", boundingBox: "block" } : { name: p.y < 5 ? "water" : "air", boundingBox: "empty" }),
    lookAt: async (p) => void (yaw = Math.sign(p.z - at.z)),
    setControlState: (key, on) => (keys[key] = on),
  };
  const physics = setInterval(() => {
    if (keys.forward) at.z += 0.1 * yaw;
    if (keys.jump && at.z >= 0.3) at.y += 0.4; // the rock holds it down until then
  }, 20);
  try {
    assert.equal(await surface(bot), true);
    assert.ok(at.y > 3);
  } finally {
    clearInterval(physics);
  }
});
