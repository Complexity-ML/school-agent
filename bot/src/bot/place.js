// Putting one block exactly where it goes.
import pathfinderPkg from "mineflayer-pathfinder";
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

// Places one block at an exact position, leaning on any solid neighbour.
export async function placeAt(bot, pos, name, creative) {
  const carried = () => bot.inventory.items().find((i) => isA(i.name, name));
  let item = carried();
  if (!item && creative) {
    const Item = (await import("prismarine-item")).default(bot.registry);
    await bot.creative.setInventorySlot(36, new Item(bot.registry.itemsByName[variants(bot.registry.itemsByName, name)[0]].id, 64));
    item = carried();
  }
  if (!item) throw new Error(`no ${name}`);
  if (occupies(bot.entity.position, pos)) {
    // The bot stands (even partly) in the cell: the server would refuse the block. Step out of the way.
    await travel(bot, new goals.GoalInvert(new goals.GoalNear(pos.x, pos.y, pos.z, 2)), "a spot out of the way", 10000);
  } else if (bot.entity.position.floored().distanceTo(pos) > 4) {
    await travel(bot, new goals.GoalNear(pos.x, pos.y, pos.z, 3), "the build spot", 15000);
  }
  bot.placing = true; // the hand is taken: no sword until the block is down
  try {
    await bot.equip(item, "hand");
    for (const [dx, dy, dz] of FACES) {
      const neighbour = bot.blockAt(pos.offset(dx, dy, dz));
      if (canLeanOn(neighbour)) return await bot.placeBlock(neighbour, { x: -dx, y: -dy, z: -dz });
    }
  } finally {
    bot.placing = false;
  }
  throw new Error("nothing to lean on");
}
