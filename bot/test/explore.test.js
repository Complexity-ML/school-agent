import { test } from "node:test";
import assert from "node:assert/strict";
import { nextPlace, notReady } from "../src/bot/seek.js";

test("explores from the nearest place to the farthest, never twice, skipping what is out of reach", () => {
  const known = { reached: [], missed: [] };
  const base = { x: 10, z: 10 };
  const keys = [];
  for (let i = 0; i < 9; i++) {
    const place = nextPlace(base, known);
    keys.push(place.key);
    known[i % 2 ? "missed" : "reached"].push(place.key);
  }
  assert.equal(new Set(keys).size, 9);
  assert.ok(!keys.includes("0,0"), "the base is not a discovery");
  assert.ok(
    keys.slice(0, 4).every((k) => k.split(",").includes("0")),
    "straight neighbours first",
  );
  assert.equal(nextPlace(base, {}, { x: 58, z: 10 }).key, "1,0", "the one on its side, without crossing the base");
  assert.equal(Math.max(...keys[8].split(",").map(Math.abs)), 2, "then one ring farther");
});

test("it does not leave without a weapon, hurt or hungry", () => {
  const bot = { health: 20, food: 20, inventory: { items: () => [] }, time: { timeOfDay: 1000 }, entity: { position: { y: 64 } } };
  assert.match(notReady(bot), /sword/);
  bot.inventory.items = () => [{ name: "wooden_sword" }];
  assert.equal(notReady(bot), null);
  bot.health = 9;
  assert.match(notReady(bot), /hurt/);
  bot.health = 20;
  bot.food = 6;
  assert.match(notReady(bot), /hungry/);
});

test("the card sets when it leaves, and only a night strategy keeps it near its house", async () => {
  const { Strategies } = await import("../src/bot/strategy.js");
  const { SENSORS } = await import("../src/bot/survival.js");
  const strategies = new Strategies(SENSORS);
  const bot = {
    health: 12,
    food: 20,
    strategies,
    inventory: { items: () => [{ name: "stone_sword" }] },
    time: { timeOfDay: 18000 },
    entity: { position: { x: 0, y: 64, z: 0 } },
    home: () => ({ origin: { x: 0, y: 64, z: 0 } }),
  };
  assert.match(notReady(bot), /hurt/);
  assert.equal(notReady(bot, { min_health: 10 }), null, "by night too: no card forbids it");
  strategies.arm({ when: "farTonight == true", moves: "home" });
  assert.match(notReady(bot, { min_health: 10 }), /night/);
});
