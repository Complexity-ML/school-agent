import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { digBlock, placeNearby, travel } from "../src/bot/survival.js";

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
    digTime: () => 0,
    stopDigging: () => {},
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

test("a trip that never arrives ends with an error, and the pathfinder is stopped", async () => {
  let stopped = false;
  const bot = { pathfinder: { goto: () => new Promise(() => {}), setGoal: (goal) => (stopped = goal === null) } };
  await assert.rejects(travel(bot, {}, "the oak_log", 20), /could not reach the oak_log/);
  assert.ok(stopped);
});

test("a dig the server never confirms ends with an error", async () => {
  let stopped = false;
  const bot = { dig: () => new Promise(() => {}), digTime: () => 0, stopDigging: () => (stopped = true) };
  const started = Date.now();
  await assert.rejects(digBlock(bot, { name: "oak_log" }), /could not break the oak_log/);
  assert.ok(stopped);
  assert.ok(Date.now() - started < 6000);
});

test("blocks at arm's height come before the top of a cut tree", async () => {
  const { reachableFirst } = await import("../src/bot/tools.js");
  const bot = { entity: { position: new Vec3(0, 64, 0) } };
  const floating = new Vec3(3, 71, 3); // 7 up, 8.7 away
  const ground = new Vec3(9, 64, 0); // 9 away, at the feet
  assert.deepEqual(reachableFirst(bot, [floating, ground]), [ground, floating]);
});

test("pushed back to the same spot again and again, the trip is retried without diagonals", async () => {
  const { EventEmitter } = await import("node:events");
  const movements = { allowSprinting: true, getMoveDiagonal: () => "diagonal" };
  const used = [];
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(2.3, 67, 18.73) },
    pathfinder: {
      movements,
      setMovements: (m) => (bot.pathfinder.movements = m),
      setGoal: () => {},
      goto: () => {
        used.push(bot.pathfinder.movements);
        // first trip: the server puts the bot back every tick; second trip arrives
        if (used.length === 1) return new Promise(() => setImmediate(() => Array.from({ length: 20 }, () => bot.emit("forcedMove"))));
        return Promise.resolve();
      },
    },
  });
  await travel(bot, {}, "the log", 1000);
  assert.equal(used.length, 2);
  assert.equal(used[1].allowSprinting, false);
  assert.equal(used[1].getMoveDiagonal(), undefined);
  assert.equal(bot.pathfinder.movements, movements, "normal movements are back");
  assert.equal(bot.listenerCount("forcedMove"), 0);
});

test("a teleport now and then is not a pushback", async () => {
  const { EventEmitter } = await import("node:events");
  let arrive;
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0, 64, 0) },
    pathfinder: { setGoal: () => {}, goto: () => new Promise((r) => (arrive = r)) },
  });
  const trip = travel(bot, {}, "x", 1000);
  await new Promise((r) => setImmediate(r)); // the trip starts once the world is checked
  for (let i = 0; i < 30; i++) {
    bot.entity.position = new Vec3(i, 64, 0); // moving on: each teleport lands somewhere new
    bot.emit("forcedMove");
  }
  arrive();
  await trip;
});

test("a block cell the bot partly stands in counts as occupied", async () => {
  const { occupies } = await import("../src/bot/tools.js");
  const feet = new Vec3(18.2, 68, 24.8); // its box reaches into z = 25
  assert.ok(occupies(feet, new Vec3(18, 68, 25)));
  assert.ok(occupies(feet, new Vec3(18, 69, 25)), "head height too");
  assert.ok(!occupies(feet, new Vec3(18, 70, 25)));
  assert.ok(!occupies(feet, new Vec3(16, 68, 25)));
});

test("before moving, the bot waits for the world around it to be loaded", async () => {
  let loaded = false;
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    blockAt: () => (loaded ? { name: "grass_block" } : null),
    waitForChunksToLoad: () => new Promise((r) => setTimeout(() => ((loaded = true), r()), 20)),
    pathfinder: { setGoal: () => {}, goto: async () => assert.ok(loaded, "no trip before the chunks are there") },
  };
  await travel(bot, {}, "x", 1000);
});
