// Finding a block that is not around the bot, as a player would: look as far as the loaded world
// goes, then walk on to discover more of it.
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { fromTheGround } from "./moves.js";
import { Alarmed, travel } from "./survival.js";

const { goals } = pathfinderPkg;

const NEAR = 32; // the bot can get there and dig in one trip
const FAR = 128;
const LEG = 48; // one leg of exploration
const LEGS = 3; // per card; the next one carries on in the same direction
const LEG_MS = 45000;
const HEADINGS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

const walkTo = (bot, x, z, what) => travel(bot, new goals.GoalNearXZ(x, z, 6), what, LEG_MS);

// Walks until one of the blocks `ids` is within NEAR. True when it is; false after LEGS legs.
export async function seek(bot, ids, what, shouldStop = () => false) {
  const find = (maxDistance) => bot.findBlocks({ matching: ids, maxDistance, count: 256 }).find((p) => fromTheGround(bot, p));
  for (let leg = 0; !find(NEAR); leg++) {
    if (leg === LEGS || shouldStop()) return false;
    const seen = find(FAR);
    const from = bot.entity.position;
    // A far block: one leg towards it. Nothing in sight: keep the same heading, turn when blocked.
    const to = seen && !bot.seekBlocked ? legTowards(from, seen) : heading(bot, from);
    try {
      await walkTo(bot, to.x, to.z, seen ? `the ${what} I see far away` : `new places, looking for ${what}`);
      bot.seekBlocked = false;
    } catch (error) {
      if (error instanceof Alarmed) throw error;
      // Water, a cliff...: try another way next time.
      bot.seekBlocked = !bot.seekBlocked;
      bot.seekHeading = ((bot.seekHeading ?? 0) + 1) % HEADINGS.length;
    }
  }
  return true;
}

export function legTowards(from, to) {
  const flat = new Vec3(to.x - from.x, 0, to.z - from.z);
  const distance = flat.norm();
  return from.plus(flat.scaled(Math.min(1, LEG / Math.max(distance, 1))));
}

function heading(bot, from) {
  const [dx, dz] = HEADINGS[bot.seekHeading ?? 0];
  return from.offset(dx * LEG, 0, dz * LEG);
}
