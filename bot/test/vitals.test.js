import { test } from "node:test";
import assert from "node:assert/strict";
import { iconOf, vitals } from "../src/bot/vitals.js";

test("the bars never leave 0 to 20, and are full before the server has spoken", () => {
  assert.deepEqual(vitals({}), { health: 20, food: 20, air: 20, held: null, bag: [] });
  const { health, food, air } = vitals({ health: 6.4, food: 3, oxygenLevel: -1 });
  assert.deepEqual({ health, food, air }, { health: 6, food: 3, air: 0 });
});

test("the bag adds up the stacks of an item and names the one in hand", () => {
  const items = [
    { name: "oak_log", count: 64 },
    { name: "oak_log", count: 6 },
    { name: "chest", count: 1 },
  ];
  const { bag, held } = vitals({ version: "1.21.4", heldItem: items[2], inventory: { items: () => items } });
  assert.equal(held, "chest");
  assert.deepEqual(bag[0], { name: "oak_log", count: 70, icon: "textures/1.21.4/blocks/oak_log.png" });
  assert.equal(iconOf("stone_pickaxe", "1.21.4"), "textures/1.21.4/items/stone_pickaxe.png");
  assert.equal(bag[1].icon, null, "no picture for a chest: its name is written");
});
