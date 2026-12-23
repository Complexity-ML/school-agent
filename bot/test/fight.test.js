import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { reaches, recoverMs, tacticFor, towerHeight } from "../src/bot/fight.js";
import { canGoOut, outmatched, tooFarTonight } from "../src/bot/survival.js";

const foe = (name, x = 2) => ({ name, type: "hostile", position: new Vec3(x, 64, 0), width: 0.6, height: 1.95 });
const at = (y = 64) => ({ position: new Vec3(0, y, 0) });

test("it strikes only what its arm reaches, never through a wall", () => {
  assert.equal(reaches({ entity: at() }, foe("zombie", 3)), true);
  assert.equal(reaches({ entity: at() }, foe("zombie", 3.6)), false, "too far: a blow in the air");
  const wall = { raycast: () => ({ name: "cobblestone" }) };
  assert.equal(reaches({ entity: at(), world: wall }, foe("zombie", 2)), false);
  assert.equal(reaches({ entity: at(67) }, foe("zombie", 1)), true, "from the top of its pillar");
});

test("each weapon gets the time to recover", () => {
  assert.equal(recoverMs({ name: "stone_sword" }), 650);
  assert.equal(recoverMs({ name: "stone_axe" }), 1250);
  assert.equal(recoverMs(undefined), 500);
});

test("what it builds depends on who attacks", () => {
  assert.equal(tacticFor([foe("zombie"), foe("husk")], 4), "tower");
  assert.equal(tacticFor([foe("zombie"), foe("skeleton")], 12), "hut");
  assert.equal(tacticFor([foe("spider")], 12), "hut");
  assert.equal(tacticFor([foe("creeper"), foe("zombie")], 64), "run");
  assert.equal(tacticFor([foe("zombie")], 2), "run", "nothing to build with");
});

test("the pillar is three blocks above the ground around it, and needs room above", () => {
  const world =
    (...solid) =>
    (p) => ({ boundingBox: solid.some((s) => p.equals(new Vec3(...s))) ? "block" : "empty" });
  const base = new Vec3(0, 64, 0);
  assert.equal(towerHeight(world(), base), 3);
  assert.equal(towerHeight(world([1, 64, 0]), base), 4, "a zombie could stand on that step");
  assert.equal(towerHeight(world([0, 67, 0]), base), 0, "under a tree");
});

test("it leaves its shelter only when it can beat what waits outside", () => {
  const bot = { entity: at(), time: { timeOfDay: 18000 }, health: 20, inventory: { items: () => [] }, entities: { 1: foe("zombie", 12) } };
  assert.equal(outmatched(bot), false);
  assert.equal(canGoOut(bot), false, "bare hands, a zombie at the door");
  bot.inventory.items = () => [{ name: "stone_sword" }];
  assert.equal(canGoOut(bot), true);
});

test("at night it stays around its house, except underground", () => {
  const bot = { entity: at(), time: { timeOfDay: 18000 }, home: () => ({ origin: new Vec3(0, 64, 0) }) };
  assert.equal(tooFarTonight(bot, { x: 40, z: 0 }), false);
  assert.equal(tooFarTonight(bot, { x: 100, z: 0 }), true);
  bot.entity = at(20);
  assert.equal(tooFarTonight(bot, { x: 100, z: 0 }), false);
  bot.entity = at();
  bot.time.timeOfDay = 1000;
  assert.equal(tooFarTonight(bot, { x: 100, z: 0 }), false);
});
