// Digging down as a careful player does: one block at a time, straight down, never blind. Before each
// block it looks at what is under it and beside it, and moves over when there is a hole, water or lava.
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { onSite } from "./home.js";
import { Alarmed, alarm, digBlock, equipFor, travel } from "./survival.js";

const { goals } = pathfinderPkg;

const FALL = 3; // a drop that does not hurt
const AROUND = 6; // how far it moves over to find sound ground
const SIDES = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const isLiquid = (block) => /water|lava|bubble_column|kelp|seagrass/.test(block?.name ?? "");
const isSolid = (block) => block?.boundingBox === "block";

// Can the block under `feet` be dug? Not above a deep hole, nor next to a liquid that would pour in.
export function soundBelow(blockAt, feet) {
  const under = feet.offset(0, -1, 0);
  if (!isSolid(blockAt(under)) || blockAt(under).diggable === false) return false;
  if ([under, ...SIDES.map(([x, z]) => under.offset(x, 0, z)), under.offset(0, -1, 0)].some((p) => isLiquid(blockAt(p)))) return false;
  for (let drop = 1; drop <= FALL; drop++) if (isSolid(blockAt(under.offset(0, -drop, 0)))) return true;
  return false;
}

// The nearest place around, at the same height, to start a shaft from.
function soundPlace(bot, feet) {
  const places = [];
  for (let x = -AROUND; x <= AROUND; x++)
    for (let z = -AROUND; z <= AROUND; z++) {
      const at = feet.offset(x, 0, z);
      const [here, head] = [bot.blockAt(at), bot.blockAt(at.offset(0, 1, 0))];
      if ((x || z) && !onSite(bot.site?.(), at) && !isLiquid(here) && !isLiquid(head) && soundBelow((p) => bot.blockAt(p), at)) places.push(at);
    }
  return places.sort((a, b) => a.distanceTo(feet) - b.distanceTo(feet));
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
  let moves = 0;
  while (!done() && bot.entity.position.y > y) {
    const danger = alarm(bot);
    if (danger) throw new Alarmed(`I stopped on the way down to ${what}: ${danger}.`);
    const feet = bot.entity.position.floored();
    if (onSite(bot.site?.(), feet) || !soundBelow((p) => bot.blockAt(p), feet)) {
      const place = soundPlace(bot, feet)[moves++ % 3]; // the first one may be out of reach
      if (!place || moves > 12) return false;
      await travel(bot, new goals.GoalBlock(place.x, place.y, place.z), `sound ground to dig down to ${what}`, 15000).catch((error) => {
        if (error instanceof Alarmed) throw error;
      });
      continue;
    }
    await center(bot, feet);
    const under = bot.blockAt(feet.offset(0, -1, 0));
    if (await equipFor(bot, under)) return false; // the right tool is gone
    await digBlock(bot, under).catch(() => bot.waitForTicks(4)); // interrupted: counted below, once more
    for (let i = 0; i < 40 && (bot.entity.position.y > feet.y - 0.5 || !bot.entity.onGround); i++) await bot.waitForTicks(1);
    if (bot.entity.position.y > feet.y - 0.5) moves++;
    if (moves > 12) return false;
  }
  return true;
}
