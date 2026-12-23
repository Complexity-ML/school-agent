import { test } from "node:test";
import assert from "node:assert/strict";
import { PLAN_FORMAT, buildOrder, parsePlan } from "../src/bot/plans.js";

test("the documented example parses", () => {
  const plan = parsePlan(PLAN_FORMAT);
  assert.deepEqual(plan.size, { x: 3, y: 2, z: 3 });
  assert.deepEqual(plan.materials, { oak_planks: 15, glass: 1 });
});

test("legend can be on its own lines and accept minecraft: names", () => {
  const plan = parsePlan("S: minecraft:stone\nlayer 1:\nSS\n.S");
  assert.deepEqual(plan.blocks, [
    { x: 0, y: 0, z: 0, block: "stone" },
    { x: 1, y: 0, z: 0, block: "stone" },
    { x: 1, y: 0, z: 1, block: "stone" },
  ]);
});

test("errors are explained in words a student understands", () => {
  assert.throws(() => parsePlan(""), /empty/);
  assert.throws(() => parsePlan("legend: A=stone\nAAA"), /before "layer 1:"/);
  assert.throws(() => parsePlan("legend: A=stone\nlayer 1:\nAB"), /"B" in layer 1 is not in the legend/);
  assert.throws(() => parsePlan("legend: A=stone\nlayer 1:\n..."), /no blocks/);
  assert.throws(() => parsePlan(`legend: A=stone\nlayer 1:\n${"A".repeat(40)}`), /too wide/);
});

test("build order goes bottom-up, far side first", () => {
  const order = buildOrder(parsePlan("legend: A=stone\nlayer 1:\nA\nA\nlayer 2:\nA").blocks);
  assert.deepEqual(
    order.map((b) => [b.y, b.z]),
    [
      [0, 1],
      [0, 0],
      [1, 0],
    ],
  );
});
