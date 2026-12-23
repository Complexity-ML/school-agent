import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { familyTotals } from "../src/bot/families.js";
import { nearestPrey } from "../src/bot/hunt.js";

test("hunts the nearest grown animal, not a young one, a monster or one it could not reach", () => {
  const at = (id, name, x, metadata = []) => [id, { id, name, metadata, position: new Vec3(x, 64, 0) }];
  const young = Object.assign([], { 16: true });
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    entities: Object.fromEntries([at(1, "zombie", 1), at(2, "cow", 3, young), at(3, "pig", 9), at(4, "cow", 20)]),
  };
  assert.equal(nearestPrey(bot).id, 3);
  assert.equal(nearestPrey(bot, new Set([3])).id, 4);
  assert.equal(nearestPrey(bot, new Set([3, 4])), undefined);
  assert.equal(nearestPrey(bot, new Set(), "cow").id, 4, "the animal the card asks for");
  assert.equal(nearestPrey(bot, new Set(), "spider"), undefined);
});

test("the rules count every meat, raw or cooked", () => {
  const counts = new Map([
    ["beef", 2],
    ["cooked_mutton", 1],
    ["rotten_flesh", 5],
  ]);
  assert.deepEqual(familyTotals(counts), { meat: 3, raw_meat: 2, cooked_meat: 1 });
});
