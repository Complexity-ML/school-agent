// Digging down as a careful player does, without knowing what the rock hides: a tight staircase. It opens
// the column beside it, looks at what shows, and only then steps down. Never the block it stands on.
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { onSite } from "./home.js";
import { placeAt } from "./place.js";
import { Alarmed, BUILDING, alarm, digBlock, equipFor, travel } from "./survival.js";

const { goals } = pathfinderPkg;

const FALL = 3; // a drop that does not hurt
const FALLING = 8; // gravel and sand come down again
const ASIDE = 5; // how far it moves over when every side is bad
// Each one is the opposite of the one two places further: down one way, then back under itself.
const SIDES = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];
const isSolid = (block) => block?.boundingBox === "block";
const liquid = (block) => (/lava/.test(block?.name ?? "") ? "lava" : /water|bubble_column|kelp|seagrass/.test(block?.name ?? "") ? "water" : null);

// Digs the cell out, then looks at what that uncovers. "open", or why not: "lava" or "water" shows,
// "tool" (none good enough), "hard" (bedrock, or it keeps falling in).
export async function openCell(bot, cell, { byHand = false } = {}) {
  for (let i = 0; i < FALLING && isSolid(bot.blockAt(cell)); i++) {
    const block = bot.blockAt(cell);
    if (block.diggable === false) return "hard";
    if ((await equipFor(bot, block)) && !byHand) return "tool";
    await digBlock(bot, block).catch(() => bot.waitForTicks(4)); // interrupted: once more
  }
  if (isSolid(bot.blockAt(cell))) return "hard";
  const shown = [cell, cell.offset(0, 1, 0), cell.offset(0, -1, 0), ...SIDES.map(([x, z]) => cell.offset(x, 0, z))].map((p) => liquid(bot.blockAt(p)));
  return shown.find((kind) => kind === "lava") ?? shown.find(Boolean) ?? "open";
}

// Closed again at once, before it pours in.
export async function plug(bot, cell) {
  const block = BUILDING.find((name) => bot.inventory.items().some((i) => i.name === name || i.name.endsWith(`_${name}`)));
  if (block) await placeAt(bot, cell, block, false, true).catch(() => {});
}

// One step of the staircase. True once the bot stands lower, "tool" without a good one, else false.
async function stepDown(bot, feet, [dx, dz], what) {
  const beside = feet.offset(dx, 0, dz);
  const below = beside.offset(0, -1, 0);
  if (onSite(bot.site?.(), beside)) return false;
  for (const cell of [beside.offset(0, 1, 0), beside, below]) {
    const state = await openCell(bot, cell);
    if (state === "open") continue;
    if (state === "lava" || state === "water") await plug(bot, cell);
    return state === "tool" ? "tool" : false;
  }
  // From here it sees the bottom of the column: ground close enough, or a cave.
  let landing = null;
  for (let drop = 0; drop < FALL && !landing; drop++) if (isSolid(bot.blockAt(below.offset(0, -drop - 1, 0)))) landing = below.offset(0, -drop, 0);
  if (!landing) return false;
  try {
    await travel(bot, new goals.GoalBlock(landing.x, landing.y, landing.z), `the next step down to ${what}`, 8000);
    return true;
  } catch (error) {
    if (error instanceof Alarmed) throw error;
    return false;
  }
}

// Right over the block to dig: with a foot on its neighbour the bot would not go down.
export async function center(bot, feet) {
  const middle = new Vec3(feet.x + 0.5, bot.entity.position.y, feet.z + 0.5);
  const off = () => Math.hypot(middle.x - bot.entity.position.x, middle.z - bot.entity.position.z);
  bot.setControlState("sneak", true);
  for (let i = 0; i < 30 && off() > 0.18; i++) {
    await bot.lookAt(middle.offset(0, 1.6, 0), true);
    bot.setControlState("forward", true);
    await bot.waitForTicks(1);
    bot.setControlState("forward", false);
  }
  bot.setControlState("sneak", false);
}

// Down to the depth `y`. False when it cannot go further down from around here.
export async function digDown(bot, y, what, done = () => false) {
  let turn = 0;
  let blocked = 0; // sides in a row
  let moves = 0;
  while (!done() && bot.entity.position.y > y) {
    const danger = alarm(bot);
    if (danger) throw new Alarmed(`I stopped on the way down to ${what}: ${danger}.`);
    const feet = bot.entity.position.floored();
    const went = await stepDown(bot, feet, SIDES[turn % 4], what);
    if (went === "tool") return false; // the right tool is gone
    if (went) {
      turn += 2;
      blocked = 0;
      continue;
    }
    turn++;
    if (++blocked < SIDES.length) continue;
    // Bad on every side: from a few blocks further.
    if (moves === SIDES.length) return false;
    const [x, z] = SIDES[moves++];
    blocked = 0;
    await travel(bot, new goals.GoalNearXZ(feet.x + x * ASIDE, feet.z + z * ASIDE, 1), `another place to dig down to ${what}`, 15000).catch((error) => {
      if (error instanceof Alarmed) throw error;
    });
  }
  return true;
}
