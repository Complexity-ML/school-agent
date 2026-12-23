import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import { closeDoorsBehind, walkThroughDoors } from "../src/bot/doors.js";

const block = (name, props = {}) => ({ name, safe: false, physical: true, openable: false, getProperties: () => props });

test("a wooden door is a way through: opened below, free above, free once open", () => {
  let next;
  const movements = { getBlock: () => next };
  walkThroughDoors(movements);
  next = block("oak_door", { open: false, half: "lower" });
  assert.equal(movements.getBlock().openable, true);
  next = block("oak_door", { open: false, half: "upper" });
  assert.equal(movements.getBlock().safe, true);
  next = block("oak_door", { open: true, half: "lower" });
  assert.deepEqual([movements.getBlock().safe, movements.getBlock().physical], [true, false]);
  next = block("iron_door", { open: false, half: "lower" });
  assert.equal(movements.getBlock().openable, false);
  next = block("stone");
  assert.equal(movements.getBlock().safe, false);
});

test("a door the bot walked through is closed once it has stepped out, not before", async () => {
  const at = new Vec3(18, 64, 25);
  let open = true;
  const bot = new EventEmitter();
  bot.entity = { position: new Vec3(18.5, 64, 25.5) }; // in the doorway
  const door = { name: "oak_door", position: at, getProperties: () => ({ open }) };
  bot.blockAt = (p) => (p.equals(at) ? door : { name: "air", position: p });
  bot.activateBlock = async () => (open = !open);
  closeDoorsBehind(bot);
  bot.emit("physicsTick");
  await new Promise(setImmediate);
  assert.equal(open, true); // still in the doorway
  bot.entity.position = new Vec3(18.5, 64, 27.5);
  bot.emit("physicsTick");
  await new Promise(setImmediate);
  assert.equal(open, false);
});
