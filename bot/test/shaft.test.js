import assert from "node:assert/strict";
import { test } from "node:test";
import { Vec3 } from "vec3";
import { digGallery } from "../src/bot/gallery.js";
import { digDown, openCell } from "../src/bot/shaft.js";

const cell = (name, solid) => ({ name, boundingBox: solid ? "block" : "empty", diggable: name !== "bedrock" });
const key = (p) => `${p.x},${p.y},${p.z}`;

// Rock under y = 64 and a bot with a pickaxe. `peeks` keeps the hidden blocks it looked at: every side solid.
function miner(changes = {}, from = new Vec3(0, 64, 0)) {
  const world = new Map(Object.entries(changes));
  const raw = (p) => world.get(key(p)) ?? cell(p.y < 64 ? "stone" : "air", p.y < 64);
  const around = (p) => [p.offset(1, 0, 0), p.offset(-1, 0, 0), p.offset(0, 1, 0), p.offset(0, -1, 0), p.offset(0, 0, 1), p.offset(0, 0, -1)];
  const bot = {
    peeks: [],
    dug: [],
    entity: { position: from.offset(0.5, 0, 0.5), onGround: true },
    health: 20,
    game: { gameMode: "survival" },
    inventory: { items: () => [{ name: "iron_pickaxe", type: 1, count: 1 }] },
    blockAt: (p) => {
      const at = p.floored();
      if (around(at).every((q) => raw(q).boundingBox === "block" || raw(q).name === "lava")) bot.peeks.push(key(at));
      return { ...raw(at), position: at, canHarvest: () => true, harvestTools: undefined, material: "mineable/pickaxe" };
    },
    equip: async () => {},
    digTime: () => 0,
    dig: async (b) => {
      bot.dug.push(key(b.position));
      world.set(key(b.position), cell("air", false));
    },
    stopDigging: () => {},
    waitForTicks: async () => {},
    pathfinder: { setGoal: () => {}, goto: async (g) => (bot.entity.position = new Vec3(g.x + 0.5, g.y ?? bot.entity.position.y, g.z + 0.5)) },
  };
  return bot;
}

test("goes down a staircase, and never looks inside the rock", async () => {
  const bot = miner();
  assert.equal(await digDown(bot, 54, "the coal"), true);
  assert.equal(bot.entity.position.y, 54);
  assert.deepEqual(bot.peeks, []);
});

test("over a cave it does not step into the hole: it goes down another way", async () => {
  const cave = {};
  for (let y = 40; y <= 61; y++) cave[`1,${y},0`] = cell("air", false);
  const bot = miner(cave);
  assert.equal(await digDown(bot, 58, "the coal"), true);
  assert.ok(bot.entity.position.y > 55, "it did not fall");
});

test("lava shows once the block next to it is gone, not before", async () => {
  const bot = miner({ "2,63,0": cell("lava", false) });
  assert.equal(await openCell(bot, new Vec3(1, 63, 0)), "lava");
  assert.deepEqual(bot.dug, ["1,63,0"]);
  assert.equal(await openCell(miner({ "0,63,0": cell("bedrock", true) }), new Vec3(0, 63, 0)), "hard");
});

test("a gallery turns away from lava and holes without knowing about them before", async () => {
  const bot = miner({ "4,44,0": cell("lava", false) }, new Vec3(0, 44, 0));
  bot.galleryHeading = 0;
  bot.blockAt(new Vec3(0, 44, 0));
  let steps = 0;
  await digGallery(bot, "coal_ore", () => ++steps > 12);
  assert.ok(!bot.dug.includes("4,44,0") && bot.entity.position.x < 4, "it turned");
});
