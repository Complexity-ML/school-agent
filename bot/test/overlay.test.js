import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { overlayShapes, stepTrail, TRAIL_LENGTH } from "../src/bot/overlay.js";

test("the trail keeps a point every half block, up to its length", () => {
  let trail = [];
  trail = stepTrail(trail, new Vec3(0, 64, 0));
  trail = stepTrail(trail, new Vec3(0.2, 64, 0));
  assert.equal(trail.length, 1, "less than half a block: same point");
  trail = stepTrail(trail, new Vec3(1, 64, 0));
  assert.equal(trail.length, 2);
  for (let i = 0; i < 200; i++) trail = stepTrail(trail, new Vec3(i, 64, 0));
  assert.equal(trail.length, TRAIL_LENGTH);
});

test("shapes: trail, target while moving, house, enemies", () => {
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    entities: { 1: { name: "zombie", type: "hostile", position: new Vec3(5, 64, 0) } },
    lastTrip: { status: "moving", target: { x: 10, y: 64, z: 3 } },
    home: () => ({ origin: { x: 16, y: 64, z: 25 }, width: 5, depth: 5, height: 2 }),
  };
  const shapes = overlayShapes(bot, [
    { x: 0, y: 64, z: 0 },
    { x: 1, y: 64, z: 0 },
  ]);
  assert.deepEqual(
    shapes.map((s) => s.id),
    ["trail", "target", "home", "enemies"],
  );
  assert.deepEqual(shapes[2].end, { x: 21, y: 67, z: 30 });
  bot.lastTrip.status = "arrived";
  bot.entities = {};
  assert.deepEqual(
    overlayShapes(bot, []).map((s) => s.id),
    ["home"],
    "no target once arrived, no enemy, no trail yet",
  );
});
