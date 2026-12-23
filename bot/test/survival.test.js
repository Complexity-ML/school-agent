import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { placeNearby } from "../src/bot/survival.js";

// A tiny world: a map of "x,y,z" -> block name, air everywhere else.
function fakeBot(world, feet) {
  const placed = [];
  const blockAt = (p) => {
    const name = world.get(`${p.x},${p.y},${p.z}`) ?? "air";
    const boundingBox = ["air", "short_grass", "fern"].includes(name) ? "empty" : "block";
    return { name, boundingBox, position: p, diggable: name !== "bedrock" };
  };
  return {
    placed,
    entity: { position: feet.offset(0.5, 0, 0.5) },
    blockAt,
    equip: async () => {},
    dig: async (block) => world.delete(`${block.position.x},${block.position.y},${block.position.z}`),
    placeBlock: async (below) => {
      const target = below.position.offset(0, 1, 0);
      world.set(`${target.x},${target.y},${target.z}`, "crafting_table");
      placed.push(target);
    },
  };
}

const table = { name: "crafting_table" };

test("places on the ground next to the bot", async () => {
  const world = new Map();
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) world.set(`${x},-1,${z}`, "grass_block");
  const bot = fakeBot(world, new Vec3(0, 0, 0));
  const block = await placeNearby(bot, table);
  assert.equal(block.name, "crafting_table");
  assert.equal(block.position.y, 0);
});

test("on a tree top, finds a spot within reach instead of giving up", async () => {
  // the bot stands on one leaves block, with leaves around its feet and air below them
  const world = new Map([["0,-1,0", "spruce_leaves"]]);
  for (const [x, z] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ])
    world.set(`${x},0,${z}`, "spruce_leaves");
  const bot = fakeBot(world, new Vec3(0, 0, 0));
  const block = await placeNearby(bot, table);
  assert.equal(block?.name, "crafting_table");
  assert.ok(bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= 4);
});

test("clears a snow layer before placing", async () => {
  const world = new Map();
  for (let x = -3; x <= 3; x++)
    for (let z = -3; z <= 3; z++) {
      world.set(`${x},-1,${z}`, "grass_block");
      if (x || z) world.set(`${x},0,${z}`, "snow");
    }
  const bot = fakeBot(world, new Vec3(0, 0, 0));
  const block = await placeNearby(bot, table);
  assert.equal(block.name, "crafting_table");
  assert.equal(block.position.y, 0);
});

test("never places in the bot's own feet or head", async () => {
  const world = new Map([["0,-1,0", "stone"]]);
  const bot = fakeBot(world, new Vec3(0, 0, 0));
  assert.equal(await placeNearby(bot, table), null);
  assert.equal(bot.placed.length, 0);
});
