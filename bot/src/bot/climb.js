// Going up on a pillar: jump, put a block under the feet, again. No path to work out, so it always
// answers, even from the bottom of a mine.
import { Vec3 } from "vec3";
import { headUnderWater } from "./breath.js";
import { isA } from "./families.js";
import { onSite } from "./home.js";
import { isTree } from "./moves.js";
import { placeNow } from "./place.js";
import { openCell, plug } from "./shaft.js";
import { alarm, digBlock, equipFor, sleep } from "./survival.js";

export const PILLAR_BLOCKS = ["dirt", "cobblestone", "cobbled_deepslate", "planks"];
const DEEP = 6; // rock above the head from which the bot is in a mine, not under a ledge
const SKY = 160;
const TRIES = 4;
const isLiquid = (block) => /water|lava/.test(block?.name ?? "");
const isSolid = (block) => block?.boundingBox === "block";

// One block higher. Throws when the server refuses the block.
export async function stepUp(bot, blocks = PILLAR_BLOCKS) {
  const under = bot.entity.position.floored();
  const block = bot.inventory.items().find((i) => blocks.some((b) => isA(i.name, b)));
  if (!block) throw new Error("I have no block left to climb on.");
  bot.placing = true; // the hand is taken: no sword until the block is down
  try {
    const plant = bot.blockAt(under);
    if (plant?.name !== "air" && plant?.diggable) await digBlock(bot, plant); // grass in the way
    await bot.equip(block, "hand");
    await bot.look(bot.entity.yaw, -Math.PI / 2, true);
    bot.setControlState("jump", true);
    for (let i = 0; i < 30 && bot.entity.position.y < under.y + 1.05; i++) await sleep(20);
    await placeNow(bot, bot.blockAt(under.offset(0, -1, 0)), new Vec3(0, 1, 0));
  } finally {
    bot.setControlState("jump", false);
    bot.placing = false;
  }
  for (let i = 0; i < 20 && !bot.entity.onGround; i++) await sleep(50);
  return under;
}

// The height of open air above a bot down a mine, or null when it is not in one. Its own roof and the
// trees do not count.
export function wayOut(blockAt, feet, site = null) {
  if (onSite(site, feet)) return null;
  let top = null;
  for (let up = 2; up <= SKY; up++) {
    const block = blockAt(feet.offset(0, up, 0));
    if (block && isSolid(block) && !isTree(block.name)) top = up;
  }
  return top !== null && top > DEEP ? feet.y + top + 1 : null;
}

// Straight up to `y`, breaking what is overhead. False when it has to stop: water or lava above, no
// block left, monsters.
export async function climbStraight(bot, y, shouldStop = () => false) {
  let failed = 0;
  while (bot.entity.position.y < y - 0.5) {
    if (shouldStop() || alarm(bot) || failed === TRIES) return false;
    // Under water it swims: each block it tried to stand on cost seconds of air, and it drowned.
    if (headUnderWater(bot)) return false;
    const feet = bot.entity.position.floored();
    const above = feet.offset(0, 2, 0);
    try {
      // Water that comes in: it swims from here on. Lava: closed again, no further.
      const state = await openCell(bot, above, { byHand: true });
      if (state === "lava") await plug(bot, above);
      if (state === "lava" || isLiquid(bot.blockAt(above))) return false;
      await stepUp(bot);
      failed = 0;
    } catch {
      failed++;
    }
  }
  return true;
}
