import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { overlayShapes } from "../src/bot/overlay.js";

test("shapes: target while moving, house, enemies", () => {
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    entities: { 1: { name: "zombie", type: "hostile", position: new Vec3(5, 64, 0) } },
    lastTrip: { status: "moving", target: { x: 10, y: 64, z: 3 } },
    home: () => ({ origin: { x: 16, y: 64, z: 25 }, width: 5, depth: 5, height: 2 }),
  };
  const shapes = overlayShapes(bot);
  assert.deepEqual(
    shapes.map((s) => s.id),
    ["target", "home", "enemies"],
  );
  assert.deepEqual(shapes[1].end, { x: 21, y: 67, z: 30 });
  bot.lastTrip.status = "arrived";
  bot.entities = {};
  assert.deepEqual(
    overlayShapes(bot).map((s) => s.id),
    ["home"],
    "no target once arrived, no enemy",
  );
});
