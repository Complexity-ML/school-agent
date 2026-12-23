import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { GoalBreak, fromTheGround, tidyMoves, withTowers } from "../src/bot/moves.js";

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
