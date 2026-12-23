// Mining for an ore nobody has seen yet, as players do: down to the depth where it is common, then a
// gallery straight ahead, with an eye on the walls.
import pathfinderPkg from "mineflayer-pathfinder";
import { digDown } from "./shaft.js";
import { Alarmed, alarm, digBlock, equipFor, sleep, travel } from "./survival.js";

const { goals } = pathfinderPkg;

const LEVELS = { coal_ore: 45, copper_ore: 48, iron_ore: 16, lapis_ore: 0, gold_ore: -16, redstone_ore: -58, diamond_ore: -58 };
const LENGTH = 48; // blocks per call; the next one goes another way
const FALLING = 8; // gravel and sand come down again
const SIDES = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];
const isLiquid = (block) => /water|lava|bubble_column|kelp|seagrass/.test(block?.name ?? "");
const isSolid = (block) => block?.boundingBox === "block";

export const depthOf = (ore) => LEVELS[ore];

// One step further, two blocks high: firm ground, and no water or lava behind what is dug.
export function safeAhead(blockAt, feet, [dx, dz]) {
  const ahead = feet.offset(dx, 0, dz);
  if (!isSolid(blockAt(ahead.offset(0, -1, 0)))) return false;
  for (const cell of [ahead, ahead.offset(0, 1, 0)]) {
    if (isSolid(blockAt(cell)) && blockAt(cell).diggable === false) return false;
    if ([cell, cell.offset(dx, 0, dz), cell.offset(dz, 0, dx), cell.offset(-dz, 0, -dx)].some((p) => isLiquid(blockAt(p)))) return false;
  }
  return !isLiquid(blockAt(ahead.offset(0, 2, 0)));
}

// Why the bot should not go down yet, or null: a pickaxe that breaks at the bottom, or a wound, and the
// trip was for nothing.
const DIGS = 100; // blocks its pickaxes must still be good for
const FIT = 14;
export function notReadyToMine(bot) {
  const left = (i) => (i.maxDurability ?? Infinity) - (i.durabilityUsed ?? 0);
  const picks = bot.inventory.items().filter((i) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name));
  if (picks.reduce((n, i) => n + left(i), 0) < DIGS) return "I need a good stone pickaxe before I dig a mine";
  if ((bot.health ?? 20) < FIT) return `I am too hurt to go down a mine (health ${Math.round(bot.health)}/20)`;
  return null;
}

// True as soon as `found()` is.
export async function digGallery(bot, ore, found, shouldStop = () => false) {
  const level = LEVELS[ore];
  const reason = notReadyToMine(bot);
  if (reason) throw new Error(reason);
  const what = `the depth of ${ore}`;
  if (bot.entity.position.y > level + 3 && !(await digDown(bot, level, what, () => shouldStop() || found()))) return found();
  let turns = 0;
  let heading = bot.galleryHeading ?? 0;
  bot.galleryHeading = (heading + 1) % SIDES.length;
  for (let step = 0; step < LENGTH && turns < SIDES.length && !shouldStop(); step++) {
    if (found()) return true;
    const danger = alarm(bot);
    if (danger) throw new Alarmed(`I stopped my gallery: ${danger}.`);
    const feet = bot.entity.position.floored();
    const side = SIDES[heading];
    if (!safeAhead((p) => bot.blockAt(p), feet, side)) {
      heading = (heading + 1) % SIDES.length;
      turns++;
      continue;
    }
    const ahead = feet.offset(side[0], 0, side[1]);
    for (const cell of [ahead.offset(0, 1, 0), ahead])
      for (let i = 0; i < FALLING && isSolid(bot.blockAt(cell)); i++) {
        if (await equipFor(bot, bot.blockAt(cell))) return found(); // the pickaxe broke
        await digBlock(bot, bot.blockAt(cell)).catch(() => sleep(200)); // interrupted: once more
      }
    try {
      await travel(bot, new goals.GoalBlock(ahead.x, ahead.y, ahead.z), "the end of my gallery", 8000);
    } catch (error) {
      if (error instanceof Alarmed) throw error;
      heading = (heading + 1) % SIDES.length; // blocked this way
      turns++;
    }
  }
  return found();
}
