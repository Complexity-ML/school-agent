import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { findKnown, sees } from "../src/bot/sight.js";
import { notReadyToMine, safeAhead } from "../src/bot/gallery.js";

// Stone everywhere except the `air` cells, one iron ore at `ore`.
function world(ore, ...air) {
  const is = (list, p) => list.some((a) => p.equals(new Vec3(...a)));
  const cube = [[0, 0, 0, 1, 1, 1]];
  const blockAt = (p) => {
    const open = is(air, p);
    return { position: p, name: open ? "air" : is([ore], p) ? "iron_ore" : "stone", boundingBox: open ? "empty" : "block", shapes: open ? [] : cube };
  };
  const step = (from, dir, range) => {
    for (let d = 0; d <= range; d += 0.02) {
      const block = blockAt(from.plus(dir.scaled(d)).floored());
      if (block.shapes.length) return block;
    }
    return null;
  };
  return {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    registry: { blocksArray: [{ id: 7, name: "iron_ore" }], blocks: { 7: { name: "iron_ore" } } },
    blockAt,
    world: { raycast: step },
    findBlocks: ({ useExtraInfo }) => [new Vec3(...ore)].filter((p) => !useExtraInfo || useExtraInfo(blockAt(p))),
  };
}
const room = [
  [0, 64, 0],
  [0, 65, 0],
  [1, 65, 0],
  [2, 65, 0],
];

test("an ore in plain view is known, a buried one is not", () => {
  assert.equal(sees(world([3, 65, 0], ...room), new Vec3(3, 65, 0)), true);
  assert.deepEqual(findKnown(world([5, 65, 0], ...room), { matching: [7], maxDistance: 32 }), [], "two blocks behind the wall");
  assert.deepEqual(findKnown(world([3, 65, 0], ...room), { matching: [7], maxDistance: 32 }), [new Vec3(3, 65, 0)]);
});

test("an ore open on a cave the bot is not in stays unknown", () => {
  assert.deepEqual(findKnown(world([8, 60, 0], ...room, [9, 60, 0]), { matching: [7], maxDistance: 32 }), []);
});

test("a gallery stops before a drop, water or lava", () => {
  const at =
    (special = {}) =>
    (p) => ({ boundingBox: "block", name: "stone", diggable: true, ...special[`${p.x},${p.y},${p.z}`] });
  const feet = new Vec3(0, 16, 0);
  assert.equal(safeAhead(at(), feet, [1, 0]), true);
  assert.equal(safeAhead(at({ "1,15,0": { boundingBox: "empty", name: "air" } }), feet, [1, 0]), false);
  assert.equal(safeAhead(at({ "2,16,0": { boundingBox: "empty", name: "lava" } }), feet, [1, 0]), false);
  assert.equal(safeAhead(at({ "1,18,0": { boundingBox: "empty", name: "water" } }), feet, [1, 0]), false);
});

test("no mine without a solid pickaxe, nor hurt", () => {
  const bot = { health: 20, inventory: { items: () => [{ name: "wooden_pickaxe", maxDurability: 59 }] } };
  assert.match(notReadyToMine(bot), /stone pickaxe/);
  bot.inventory.items = () => [{ name: "stone_pickaxe", maxDurability: 131, durabilityUsed: 60 }];
  assert.match(notReadyToMine(bot), /stone pickaxe/, "nearly worn out");
  bot.inventory.items = () => [{ name: "stone_pickaxe", maxDurability: 131, durabilityUsed: 3 }];
  assert.equal(notReadyToMine(bot), null);
  bot.health = 9;
  assert.match(notReadyToMine(bot), /hurt/);
});
