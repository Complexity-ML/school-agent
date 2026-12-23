import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { climbStraight, wayOut } from "../src/bot/climb.js";

const column =
  (from, to, name = "stone") =>
  (p) =>
    p.y >= from && p.y <= to ? { name, boundingBox: "block" } : { name: "air", boundingBox: "empty" };

test("down a mine it knows how high the open air is", () => {
  assert.equal(wayOut(column(44, 71), new Vec3(0, 42, 0)), 72);
});

test("under a ledge, a tree or its own roof it is not in a mine", () => {
  assert.equal(wayOut(column(68, 69), new Vec3(0, 64, 0)), null);
  assert.equal(wayOut(column(68, 80, "oak_log"), new Vec3(0, 64, 0)), null);
  const house = { origin: { x: -2, y: 64, z: -2 }, width: 5, depth: 5, height: 3 };
  assert.equal(wayOut(column(66, 90), new Vec3(0, 64, 0), house), null);
});

test("under water it hands over to swimming at once, without spending its air on blocks", async () => {
  const bot = {
    entity: { position: new Vec3(0.5, 50, 0.5) },
    entities: {},
    blockAt: () => ({ name: "water", boundingBox: "empty" }),
    inventory: { items: () => assert.fail("it looked for a block to climb on") },
  };
  assert.equal(await climbStraight(bot, 60), false);
});
