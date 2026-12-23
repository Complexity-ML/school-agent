// Mining for an ore nobody has seen yet, as players do: down to the depth where it is common, then a
// gallery straight ahead, with an eye on the walls.
import pathfinderPkg from "mineflayer-pathfinder";
import { digDown, openCell, plug } from "./shaft.js";
import { Alarmed, alarm, travel } from "./survival.js";

const { goals } = pathfinderPkg;

const LEVELS = { coal_ore: 45, copper_ore: 48, iron_ore: 16, lapis_ore: 0, gold_ore: -16, redstone_ore: -58, diamond_ore: -58 };
const LENGTH = 48; // blocks per call; the next one goes another way
const SIDES = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];
const isSolid = (block) => block?.boundingBox === "block";

export const depthOf = (ore) => LEVELS[ore];

// Why the bot should not go down yet, or null: a pickaxe that breaks at the bottom, or a wound, and the
// trip was for nothing.
const DIGS = 100; // blocks its pickaxes must still be good for
const FIT = 14;
// The blocks its good pickaxes can still break.
export function digsLeft(bot) {
  const picks = (bot.inventory?.items?.() ?? []).filter((i) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name));
  return picks.reduce((n, i) => n + (i.maxDurability ?? 999) - (i.durabilityUsed ?? 0), 0);
}

export function notReadyToMine(bot) {
  if (digsLeft(bot) < DIGS) return "I need a good stone pickaxe before I dig a mine";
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
    // It opens the two blocks ahead and looks: water, lava or a hole, and it goes another way.
    const ahead = feet.offset(side[0], 0, side[1]);
    let state = "open";
    for (const cell of [ahead.offset(0, 1, 0), ahead]) {
      state = await openCell(bot, cell);
      if (state === "lava" || state === "water") await plug(bot, cell);
      if (state !== "open") break;
    }
    if (state === "tool") return found(); // the pickaxe broke
    if (state !== "open" || !isSolid(bot.blockAt(ahead.offset(0, -1, 0)))) {
      heading = (heading + 1) % SIDES.length;
      turns++;
      continue;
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
