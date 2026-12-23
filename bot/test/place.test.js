import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { placeAt } from "../src/bot/place.js";

test("the bag changes on the way: it still holds out the block to place, not what took its slot", async () => {
  let items = [{ name: "oak_planks", slot: 36 }];
  const placed = [];
  const bot = {
    entity: { position: new Vec3(0.5, 1, 0.5) },
    inventory: { items: () => items },
    blockAt: (p) => (p.y < 1 ? { name: "stone", boundingBox: "block" } : { name: "air", boundingBox: "empty" }),
    // Like mineflayer: whatever is in the slot the item object remembers.
    equip: async (item) => (bot.heldItem = items.find((i) => i.slot === item.slot)),
    placeBlock: async () => void placed.push(bot.heldItem?.name),
  };
  // A bite under way swaps the planks and the apple.
  bot.meal = new Promise((done) => setTimeout(done, 20)).then(() => {
    items = [
      { name: "apple", slot: 36 },
      { name: "oak_planks", slot: 37 },
    ];
  });
  await placeAt(bot, new Vec3(2, 1, 0), "planks", false);
  assert.deepEqual(placed, ["oak_planks"]);
});
