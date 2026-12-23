import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { createRequire } from "node:module";
import { climbStraight, ontoLedge, wayOut } from "../src/bot/climb.js";
import { startBreathing } from "../src/bot/breath.js";
import { neverDigWater } from "../src/bot/survival.js";

const require = createRequire(import.meta.url);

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

test("flooded meanwhile, a block is not dug any more: nobody scrapes at the water", async () => {
  const dug = [];
  const world = { "0,0,0": "water", "1,0,0": "stone" };
  const bot = { dig: async (block) => dug.push(block.position.x), blockAt: (p) => ({ name: world[`${p.x},${p.y},${p.z}`], position: p }) };
  neverDigWater(bot);
  for (const x of [0, 1]) await bot.dig({ name: "stone", position: new Vec3(x, 0, 0) });
  assert.deepEqual(dug, [1]);
});

test("in a lake walled in by rock, it opens the edge and climbs out of the water", async () => {
  // The real physics of the game: a well one block wide, four blocks of water, stone all round.
  const registry = require("prismarine-registry")("1.21.4");
  const Block = require("prismarine-block")(registry);
  const { Physics, PlayerState } = require("prismarine-physics");
  const open = new Set();
  const blockAt = (point) => {
    const p = point.floored();
    const well = p.x === 0 && p.z === 0 && p.y >= 50 && p.y <= 54;
    const name = open.has(p.toString()) || (well && p.y === 54) ? "air" : well ? "water" : "stone";
    const block = Block.fromStateId(registry.blocksByName[name].minStateId, 0);
    block.position = p;
    return block;
  };
  const keys = {};
  const vec = () => new Vec3(0, 0, 0);
  const entity = {
    position: new Vec3(0.5, 52.9, 0.5),
    velocity: vec(),
    onGround: false,
    isInWater: true,
    yaw: 0,
    pitch: 0,
    effects: {},
    attributes: {},
    metadata: [],
  };
  const bot = {
    version: "1.21.4",
    registry,
    entity,
    entities: {},
    blockAt,
    oxygenLevel: 20,
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    inventory: { slots: [], items: () => [] },
    digTime: () => 400,
    dig: async (block) => {
      await new Promise((r) => setTimeout(r, 400));
      open.add(block.position.toString());
    },
    stopDigging() {},
    setControlState: (key, on) => (keys[key] = on),
    lookAt: async (p) => {
      const d = p.minus(entity.position);
      entity.yaw = Math.atan2(-d.x, -d.z);
    },
    waitForTicks: (n) => new Promise((r) => setTimeout(r, n * 50)),
  };
  for (const key of ["forward", "back", "left", "right", "jump", "sprint", "sneak"]) keys[key] = false;
  const physics = Physics(registry, { getBlock: blockAt });
  const ticks = setInterval(() => physics.simulatePlayer(new PlayerState(bot, keys), { getBlock: blockAt }).apply(bot), 50);
  const release = startBreathing(bot);
  try {
    assert.equal(await ontoLedge(bot), true);
    assert.equal(entity.position.floored().y, 54);
    assert.equal(open.size, 3); // the room over its head and two blocks at the edge, no more
  } finally {
    clearInterval(ticks);
    release();
  }
});
