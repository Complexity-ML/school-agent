import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { seek } from "../src/bot/seek.js";

// A flat world with one tree: walking puts the bot where the goal says.
function world(tree, { blocked = () => false } = {}) {
  const trips = [];
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    findBlocks: ({ maxDistance }) => (tree && tree.distanceTo(bot.entity.position) <= maxDistance ? [tree] : []),
    blockAt: (p) => ({ name: tree?.equals(p) ? "oak_log" : "dirt", boundingBox: "block" }),
    pathfinder: {
      setGoal: () => {},
      goto: async (goal) => {
        trips.push([goal.x, goal.z]);
        if (blocked(goal)) throw new Error("No path to the goal!");
        bot.entity.position = new Vec3(goal.x, 64, goal.z);
      },
    },
  };
  return { bot, trips };
}

test("a tree nearby needs no walk", async () => {
  const { bot, trips } = world(new Vec3(10, 64, 0));
  assert.equal(await seek(bot, [1], "log"), true);
  assert.equal(trips.length, 0);
});

test("a tree in sight far away: walks towards it", async () => {
  const { bot, trips } = world(new Vec3(0, 64, -100));
  assert.equal(await seek(bot, [1], "log"), true);
  assert.deepEqual(trips, [
    [0, -48],
    [0, -96],
  ]);
});

test("nothing in sight: explores, gives up after three legs, and turns when the way is blocked", async () => {
  const { bot, trips } = world(null, { blocked: (goal) => goal.x > 0 });
  assert.equal(await seek(bot, [1], "log"), false);
  assert.deepEqual(trips, [
    [48, 0],
    [0, 48],
    [0, 96],
  ]);
});
