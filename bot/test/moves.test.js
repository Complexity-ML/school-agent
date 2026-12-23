import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { GoalBreak, fromDryLand, fromTheGround, tidyMoves, withTowers } from "../src/bot/moves.js";

// A trunk standing on grass at y=0: logs from y=1 to y=8.
const blockAt = (p) => {
  const name = p.y <= 0 ? "grass_block" : p.x === 0 && p.z === 0 && p.y <= 8 ? "oak_log" : "air";
  return { name, position: p, boundingBox: name === "air" ? "empty" : "block" };
};

test("only the logs within arm's reach from the ground are cut", () => {
  const cut = [1, 2, 3, 4, 5, 6, 7, 8].filter((y) => fromTheGround({ blockAt }, new Vec3(0, y, 0)));
  assert.deepEqual(cut, [1, 2, 3, 4, 5]);
  assert.ok(fromTheGround({ blockAt }, new Vec3(3, 0, 0)), "ground blocks are not concerned");
});

test("a log 5 up is reached from the ground beside the trunk, not from too far", () => {
  const log = new Vec3(0, 5, 0);
  const goal = new GoalBreak(log, { raycast: () => ({ position: log }) });
  assert.ok(goal.isEnd(new Vec3(1, 1, 0)));
  assert.ok(!goal.isEnd(new Vec3(4, 1, 0)));
});

test("no pillar, no walk on leaves; pillars only while building", async () => {
  const movements = {
    allow1by1towers: true,
    getMoveForward: (_node, _dir, neighbors) => neighbors.push({ on: "oak_leaves", cost: 1 }, { on: "dirt", cost: 1 }),
    getMoveJumpUp: () => {},
    getMoveDiagonal: () => {},
    getBlock: (next) => ({ type: next.on === "oak_leaves" ? 7 : 1 }),
  };
  tidyMoves(movements, {
    itemsByName: { dirt: { id: 3 } },
    blocksArray: [
      { name: "oak_leaves", id: 7 },
      { name: "dirt", id: 1 },
    ],
  });
  const steps = [];
  movements.getMoveForward({}, {}, steps);
  assert.deepEqual(
    steps.map((s) => s.cost),
    [9, 1],
  );
  assert.equal(movements.allow1by1towers, false);
  await withTowers({ pathfinder: { movements } }, async () => assert.equal(movements.allow1by1towers, true));
  assert.equal(movements.allow1by1towers, false);
});

test("it goes round a solid corner instead of rubbing against it", () => {
  // Something solid at the feet or the head on one side of the diagonal (1, 1).
  const run = (solid) => {
    const movements = {
      getMoveForward: () => {},
      getMoveJumpUp: () => {},
      getMoveDiagonal: (_node, _dir, neighbors) => neighbors.push({ cost: 1 }),
      getBlock: (_node, dx, dy, dz) => ({ physical: `${dx},${dy},${dz}` === solid }),
    };
    tidyMoves(movements, { itemsByName: { dirt: { id: 3 } }, blocksArray: [] });
    const steps = [];
    movements.getMoveDiagonal({}, { x: 1, z: 1 }, steps);
    return steps.length;
  };
  assert.equal(run("none"), 1);
  for (const corner of ["1,0,0", "0,0,1", "1,1,0", "0,1,1"]) assert.equal(run(corner), 0, corner);
});

test("a tree on dry land comes before one standing in water", () => {
  // Ground at y=0. Two trunks: x=0 in a pond one block deep, x=10 on grass.
  const pond = (p) => {
    const trunk = (p.x === 0 || p.x === 10) && p.z === 0 && p.y >= 1;
    const name = p.y <= 0 ? "dirt" : trunk ? "oak_log" : p.y === 1 && Math.abs(p.x) < 5 ? "water" : "air";
    return { name, boundingBox: name === "air" || name === "water" ? "empty" : "block" };
  };
  assert.equal(fromDryLand({ blockAt: pond }, new Vec3(0, 2, 0)), false);
  assert.equal(fromDryLand({ blockAt: pond }, new Vec3(10, 2, 0)), true);
  const log = new Vec3(0, 5, 0);
  const world = { raycast: () => ({ position: log }), getBlock: pond };
  assert.ok(new GoalBreak(log, world).isEnd(new Vec3(1, 1, 0)));
  assert.ok(!new GoalBreak(log, world, { dry: true }).isEnd(new Vec3(1, 1, 0)));
});

test("bamboo is cut with the sword", async () => {
  const { equipFor } = await import("../src/bot/survival.js");
  const held = [];
  const bot = { inventory: { items: () => [{ name: "stone_axe" }, { name: "wooden_sword" }] }, equip: async (i) => void held.push(i.name) };
  assert.equal(await equipFor(bot, { name: "bamboo", material: "mineable/axe", canHarvest: () => true }), null);
  assert.deepEqual(held, ["wooden_sword"]);
});
