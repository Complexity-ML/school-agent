import assert from "node:assert/strict";
import { test } from "node:test";
import prismarineBlock from "prismarine-block";
import prismarineRegistry from "prismarine-registry";
import { isA } from "../src/bot/families.js";
import { fuelFor } from "../src/bot/smelt.js";
import { fixOreSpeeds, lacksTool, toolKind } from "../src/bot/survival.js";

test("fuel: coal first, wood when there is not enough coal", () => {
  const coal = { name: "coal", count: 1 };
  const planks = { name: "oak_planks", count: 8 };
  assert.deepEqual(fuelFor([planks, coal], 3), { item: coal, needed: 1 });
  assert.deepEqual(fuelFor([planks, coal], 9), { item: planks, needed: 6 });
  assert.equal(fuelFor([], 1), null);
});

test("an ore is the same in deepslate", () => {
  assert.ok(isA("deepslate_iron_ore", "iron_ore"));
  assert.ok(isA("iron_ore", "iron_ore"));
  assert.ok(!isA("nether_gold_ore", "gold_ore"));
});

test("diamonds need an iron pickaxe: known before going down", () => {
  const items = { 1: { name: "iron_pickaxe" }, 2: { name: "diamond_pickaxe" }, 3: { name: "stone_pickaxe" } };
  const bot = (type) => ({ registry: { items }, inventory: { items: () => [{ type }] } });
  const ore = { name: "diamond_ore", harvestTools: { 1: true, 2: true } };
  assert.match(lacksTool(bot(3), ore), /iron_pickaxe or better/);
  assert.equal(lacksTool(bot(1), ore), null);
  assert.equal(lacksTool(bot(3), { name: "dirt" }), null);
});

test("ores are for the pickaxe, whatever the game's class for them", () => {
  assert.equal(toolKind({ material: "incorrect_for_wooden_tool" }), "pickaxe");
  assert.equal(toolKind({ material: "mineable/shovel" }), "shovel");
});

test("an ore takes the time the game asks for", () => {
  const registry = prismarineRegistry("1.21.4");
  fixOreSpeeds(registry);
  const ore = prismarineBlock(registry).fromStateId(registry.blocksByName.iron_ore.defaultState, 0);
  assert.equal(ore.digTime(registry.itemsByName.stone_pickaxe.id, false, false, false, [], {}), 1150);
});
