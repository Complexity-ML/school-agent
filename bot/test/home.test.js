import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homePlan } from "../src/bot/plans.js";
import { HomeStore, countDecor, decorSpots, homeState, inHomeShell, onSite, siteOf, sizeFor } from "../src/bot/home.js";

const at = (cells, x, y, z) => cells.some((c) => c.x === x && c.y === y && c.z === z);

test("a 5x5 house: walls 2 high with a door, a roof, the inside cleared", () => {
  const plan = homePlan({ width: 5, depth: 5, height: 2 });
  assert.equal(plan.materials.planks, 16 * 2 - 2 + 25);
  assert.ok(!at(plan.blocks, 2, 0, 0) && !at(plan.blocks, 2, 1, 0), "door in the middle of the front wall");
  assert.ok(at(plan.clear, 2, 0, 0) && at(plan.clear, 2, 1, 0));
  assert.ok(at(plan.clear, 2, 1, 2), "inside is air");
  assert.ok(at(plan.blocks, 2, 2, 2), "roof on top");
});

test("growing from the same corner clears the old walls now inside", () => {
  const small = homePlan({ width: 5, depth: 5, height: 2 });
  const big = homePlan({ width: 7, depth: 7, height: 2 });
  const oldInnerWalls = small.blocks.filter((b) => b.y < 2 && (b.x === 4 || b.z === 4) && b.x > 0 && b.z > 0);
  assert.ok(oldInnerWalls.length > 0);
  for (const b of oldInnerWalls) assert.ok(at(big.clear, b.x, b.y, b.z), `${b.x},${b.y},${b.z} cleared`);
  for (const b of small.blocks.filter((b) => b.y === 2)) assert.ok(at(big.blocks, b.x, b.y, b.z), "old roof is part of the new one");
});

test("sizes out of range are refused", () => {
  assert.throws(() => homePlan({ width: 2 }), /width must be between 3 and 15/);
  assert.throws(() => homePlan({ height: 9 }), /height must be between 2 and 6/);
});

test("the house is kept on disk, and the cards see 0 until one is finished", () => {
  const file = join(mkdtempSync(join(tmpdir(), "home-")), "home.json");
  assert.deepEqual(homeState(new HomeStore(file).get()), { width: 0, depth: 0, height: 0 });
  new HomeStore(file).set({ origin: { x: 1, y: 64, z: 2 }, built: { width: 5, depth: 5, height: 2 } });
  assert.deepEqual(homeState(new HomeStore(file).get()), { width: 5, depth: 5, height: 2 });
});

test("the floor follows the ground, not a bump the bot stands on; holes under it are filled", async () => {
  const { Vec3 } = await import("vec3");
  const { foundation, groundLevel } = await import("../src/bot/tools.js");
  // grass at y=63 everywhere, one dirt bump at y=64, two holes, and an old plank wall at y=65
  const world = new Map();
  for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) world.set(`${x},63,${z}`, "grass_block");
  world.set("2,64,2", "dirt");
  world.delete("0,63,0");
  world.delete("4,63,4");
  world.set("1,65,0", "spruce_planks");
  const bot = {
    blockAt: (p) => {
      const name = world.get(`${p.x},${p.y},${p.z}`) ?? "air";
      return { name, boundingBox: name === "air" ? "empty" : "block" };
    },
  };
  const size = { x: 5, y: 3, z: 5 };
  const y = groundLevel(bot, new Vec3(0, 65, 0), size, "planks");
  assert.equal(y, 64);
  const holes = foundation(bot, new Vec3(0, y, 0), size, "planks").map((h) => `${h.x},${h.z}`);
  assert.deepEqual(holes.sort(), ["0,0", "4,4"]);
});

test("the plan says where the door goes: middle of the front wall, left open for it", () => {
  const plan = homePlan({ width: 7, depth: 5, height: 3 });
  assert.deepEqual(plan.door, { x: 3, y: 0, z: 0 });
  assert.ok(at(plan.clear, 3, 0, 0) && at(plan.clear, 3, 1, 0));
  assert.ok(at(plan.blocks, 3, 2, 0), "wall above a 2-high door");
});

test("the house shell is walls, roof and foundation, nothing outside", () => {
  const home = { origin: { x: 16, y: 64, z: 25 }, width: 5, depth: 5, height: 2 };
  assert.ok(inHomeShell(home, { x: 18, y: 66, z: 27 })); // roof
  assert.ok(inHomeShell(home, { x: 16, y: 64, z: 25 })); // wall corner
  assert.ok(inHomeShell(home, { x: 18, y: 63, z: 27 })); // foundation
  assert.ok(!inHomeShell(home, { x: 21, y: 64, z: 27 })); // outside
  assert.ok(!inHomeShell(home, { x: 18, y: 67, z: 27 })); // above the roof
  assert.ok(!inHomeShell(null, { x: 18, y: 66, z: 27 })); // no house yet
});

test("a finished plank house turns to stone by itself, walls first, keeping some for the tools", async () => {
  const { Vec3 } = await import("vec3");
  const { makeExecutors } = await import("../src/bot/tools.js");
  const data = (await import("minecraft-data")).default("1.21.4");
  const key = (p) => `${p.x},${p.y},${p.z}`;
  const world = new Map();
  for (let x = -2; x < 8; x++) for (let z = -4; z < 8; z++) world.set(`${x},63,${z}`, "grass_block");
  const plan = homePlan({ width: 5, depth: 5, height: 2 });
  for (const b of plan.blocks) world.set(`${b.x},${64 + b.y},${b.z}`, "oak_planks");
  for (const b of plan.floor) world.set(`${b.x},63,${b.z}`, "oak_planks");
  world.delete("0,64,3"); // a hole a creeper made
  const stack = { name: "cobblestone", type: data.itemsByName.cobblestone.id, count: 40 };
  const bot = {
    registry: data,
    game: { gameMode: "survival" },
    time: { timeOfDay: 3000 },
    health: 20,
    food: 20,
    entities: {},
    entity: { position: new Vec3(2.5, 64, 2.5) },
    inventory: { items: () => [stack], slots: [] },
    pathfinder: { movements: {}, setMovements() {}, setGoal() {}, goto: async () => {} },
    blockAt: (p) => {
      const name = world.get(key(p)) ?? "air";
      return { name, type: name, position: p, boundingBox: name === "air" ? "empty" : "block", diggable: true };
    },
    equip: async () => {},
    dig: async (b) => world.delete(key(b.position)),
    digTime: () => 0,
    stopDigging() {},
    placeBlock: async (b, f) => (stack.count--, world.set(key(b.position.offset(f.x, f.y, f.z)), "cobblestone")),
  };
  const store = { get: () => ({ origin: { x: 0, y: 64, z: 0 }, built: { width: 5, depth: 5, height: 2, material: "planks" } }), set() {} };
  const { reinforce_home } = makeExecutors(bot, { home: store });
  assert.equal(await reinforce_home(), "House reinforced: 8 of 55 blocks are stone.");
  assert.ok(![...world].some(([k, n]) => k.split(",")[1] === "66" && n === "cobblestone"), "walls before the roof");
  for (let i = 0; i < 3; i++) await reinforce_home();
  assert.equal(world.get("0,64,3"), "cobblestone", "the hole is repaired");
  assert.equal(stack.count, 8, "stone is kept for the tools");
  stack.count = 60;
  for (let i = 0; i < 3; i++) await reinforce_home();
  assert.equal(await reinforce_home(), null, "all stone: nothing left to do");
});

test("decoration stands along the walls, never in line with the door, and is counted", () => {
  const home = { origin: { x: 10, y: 64, z: 20 }, built: { width: 5, depth: 5 }, decor: { torch: 1 } };
  const spots = decorSpots(home);
  assert.equal(spots.length, 6);
  assert.ok(spots.every((p) => p.x !== 12 && p.x > 10 && p.x < 14 && p.z > 20 && p.z < 24));
  assert.equal(countDecor(home, (p) => (p.x === 11 ? "chest" : "air")).chest, 3);
  assert.equal(countDecor(home, () => undefined).torch, 1, "too far to see: as last counted");
  assert.equal(countDecor({ origin: home.origin, built: null }, () => "torch").torch, 0, "no house, no decoration");
});

test("when the house grows, furniture in the new way in is taken back, the rest stays", () => {
  const spots = (w) => decorSpots({ origin: { x: 0, y: 64, z: 0 }, built: { width: w, depth: w } });
  const has = (list, p) => list.some((s) => s.x === p.x && s.z === p.z);
  assert.ok(spots(5).some((p) => p.x === 3) && !spots(7).some((p) => p.x === 3), "x = 3 becomes the line of the door");
  assert.ok(has(spots(7), { x: 1, z: 1 }), "along the left wall nothing moves");
});

test("the house grows with its furniture, just enough, up to the biggest size", () => {
  const built = { width: 5, depth: 5, height: 2, material: "planks" };
  assert.deepEqual(sizeFor(built, 6), built, "six pieces fit in 5x5");
  assert.deepEqual(sizeFor(built, 7), { ...built, width: 7, depth: 7 });
  assert.equal(sizeFor(built, 13).width, 9);
  assert.equal(sizeFor(built, 500), null);
});

test("the ground around the house is not dug, beyond it and trees above it are", () => {
  const home = { origin: { x: 0, y: 64, z: 0 }, width: 5, depth: 5, height: 2 };
  assert.ok(inHomeShell(home, { x: 2, y: 63, z: -1 }), "the doorstep");
  assert.ok(inHomeShell(home, { x: 6, y: 62, z: 6 }));
  assert.ok(!inHomeShell(home, { x: 2, y: 63, z: -3 }));
  assert.ok(!inHomeShell(home, { x: 6, y: 65, z: 2 }), "a tree next to it");
});

test("the house has a floor inside and in the doorway, and no hole starts there", () => {
  const { floor } = homePlan({ width: 5, depth: 5, height: 3 });
  assert.equal(floor.length, 10);
  assert.ok(floor.every((c) => c.y === -1));
  assert.ok(
    floor.some((c) => c.x === 2 && c.z === 0),
    "the doorway",
  );
  const site = siteOf({ origin: { x: 0, y: 64, z: 0 }, built: null, size: { width: 5, depth: 5, height: 3 } });
  assert.equal(onSite(site, { x: 2, y: 64, z: 2 }), true, "even while it is being enlarged");
  assert.equal(onSite(site, { x: 2, y: 30, z: 2 }), true);
  assert.equal(onSite(site, { x: 12, y: 64, z: 2 }), false);
  assert.equal(onSite(null, { x: 2, y: 64, z: 2 }), false);
});
