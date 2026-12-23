// Putting one block exactly where it goes.
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { isA, variants } from "./families.js";
import { canLeanOn, travel } from "./survival.js";

const { goals } = pathfinderPkg;

const FACES = [
  [0, -1, 0],
  [0, 1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
];

// Does a player standing at `feet` (0.6 wide, 1.8 tall) overlap the block cell `cell`?
export function occupies(feet, cell) {
  const overlap = (a0, a1, b0) => a0 < b0 + 1 && a1 > b0;
  return overlap(feet.x - 0.3, feet.x + 0.3, cell.x) && overlap(feet.y, feet.y + 1.8, cell.y) && overlap(feet.z - 0.3, feet.z + 0.3, cell.z);
}

// Puts the block in hand against `reference` with the head turned at once. bot.placeBlock turns it little
// by little and waits: a bot in mid-jump is back on the ground before the block leaves.
export function placeNow(bot, reference, face) {
  if (!bot._placeBlockWithOptions) return bot.placeBlock(reference, face);
  return bot._placeBlockWithOptions(reference, face, { swingArm: "right", forceLook: true });
}

// Places one block at an exact position, leaning on any solid neighbour. `quick`: no time to turn the head.
export async function placeAt(bot, pos, name, creative, quick = false) {
  const carried = () => bot.inventory.items().find((i) => isA(i.name, name));
  if (!carried() && creative) {
    const Item = (await import("prismarine-item")).default(bot.registry);
    await bot.creative.setInventorySlot(36, new Item(bot.registry.itemsByName[variants(bot.registry.itemsByName, name)[0]].id, 64));
  }
  if (!carried()) throw new Error(`no ${name}`);
  if (occupies(bot.entity.position, pos)) {
    // The bot stands (even partly) in the cell: the server would refuse the block. Step out of the way.
    await travel(bot, new goals.GoalInvert(new goals.GoalNear(pos.x, pos.y, pos.z, 2)), "a spot out of the way", 10000);
  } else if (bot.entity.position.floored().distanceTo(pos) > 4) {
    await travel(bot, new goals.GoalNear(pos.x, pos.y, pos.z, 3), "the build spot", 15000);
  }
  await bot.meal?.catch(() => {});
  bot.placing = true; // the hand is taken: no sword and no bite until the block is down
  try {
    // Looked up now, not before walking: equip() takes whatever is in the slot the item had, and on the
    // way the bag changes. It once held out an apple to build a wall.
    const item = carried();
    if (!item) throw new Error(`no ${name}`);
    await bot.equip(item, "hand");
    for (const [dx, dy, dz] of FACES) {
      const neighbour = bot.blockAt(pos.offset(dx, dy, dz));
      if (canLeanOn(neighbour))
        return await (quick ? placeNow(bot, neighbour, new Vec3(-dx, -dy, -dz)) : bot.placeBlock(neighbour, { x: -dx, y: -dy, z: -dz }));
    }
  } finally {
    bot.placing = false;
  }
  throw new Error("nothing to lean on");
}
