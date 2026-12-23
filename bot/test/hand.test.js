import assert from "node:assert/strict";
import { test } from "node:test";
import { watchHand } from "../src/bot/hand.js";

test("the hand shows the held item, and swings while the bot digs or hits", () => {
  const swings = [];
  const bot = { version: "1.21.4", heldItem: null, swingArm: (hand) => swings.push(hand) };
  const hand = watchHand(bot);
  assert.deepEqual(hand(), { icon: null, swinging: false });
  bot.heldItem = { name: "stone_pickaxe" };
  bot.swingArm("right");
  assert.deepEqual(swings, ["right"]);
  assert.equal(hand().swinging, true);
  assert.match(hand().icon, /items\/stone_pickaxe\.png$/);
});
