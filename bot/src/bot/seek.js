// Finding a block that is not around the bot, as a player would: look as far as the loaded world
// goes, then walk on to discover more of it.
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { variants } from "./families.js";
import { fromTheGround, withTowers } from "./moves.js";
import { Alarmed, travel } from "./survival.js";

const { goals } = pathfinderPkg;

const NEAR = 32; // the bot can get there and dig in one trip
const FAR = 160; // from the surface down to the deepest ores
const DOWN = 24; // one leg of digging down
const ABOVE = 8; // close enough on the map to dig down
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
      if (seen && Math.hypot(seen.x - from.x, seen.z - from.z) <= ABOVE) {
        const y = Math.max(seen.y, from.y - DOWN);
        await travel(bot, new goals.GoalNear(seen.x, y, seen.z, 3), `the ${what} I know below`, LEG_MS);
        continue;
      }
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

// Exploring: the land around the base is cut into squares, visited from the nearest to the farthest.
const PLACE = 48;
export function nextPlace(base, { reached = [], missed = [] } = {}) {
  const seen = new Set(["0,0", ...reached, ...missed]);
  for (let ring = 1; ; ring++) {
    const around = [];
    for (let x = -ring; x <= ring; x++)
      for (let z = -ring; z <= ring; z++) if (Math.max(Math.abs(x), Math.abs(z)) === ring && !seen.has(`${x},${z}`)) around.push({ x, z });
    around.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
    if (around[0]) return { key: `${around[0].x},${around[0].z}`, x: base.x + around[0].x * PLACE, z: base.z + around[0].z * PLACE };
  }
}

const WORTH_TELLING = ["coal_ore", "iron_ore", "copper_ore", "gold_ore", "diamond_ore", "log", "pumpkin", "melon", "sugar_cane", "bell"];
const MISSES = 3; // places out of reach (sea, cliff) tried in one go

// Walks to the next place it does not know. `memory` keeps the places from one call to the next.
export async function explore(bot, memory, shouldStop = () => false) {
  const base = memory.get()?.origin ?? memory.get()?.explored?.base ?? bot.entity.position.floored();
  for (let miss = 0; miss < MISSES && !shouldStop(); miss++) {
    const known = memory.get()?.explored ?? { base: { x: base.x, y: base.y, z: base.z }, reached: [], missed: [] };
    const place = nextPlace(base, known);
    const note = (list) => memory.set({ ...memory.get(), explored: { ...known, [list]: [...known[list], place.key] } });
    try {
      await walkTo(bot, place.x, place.z, "a new place");
    } catch (error) {
      if (error instanceof Alarmed) throw error;
      note("missed");
      continue;
    }
    note("reached");
    const ids = (name) => variants(bot.registry.blocksByName, name).map((n) => bot.registry.blocksByName[n].id);
    const seen = WORTH_TELLING.filter((name) => bot.findBlocks({ matching: ids(name), maxDistance: PLACE, count: 1 }).length);
    return `Explored a new place at ${Math.round(place.x)} ${Math.round(place.z)} (${known.reached.length + 1} so far). I see: ${seen.join(", ") || "nothing special"}.`;
  }
  throw new Error("The places around are out of reach (water, cliffs): I will try others next time.");
}

// Back up from a mine: straight up, on a pillar of what was dug on the way down.
const LIFT = 12;
export async function climbTo(bot, y) {
  const { movements } = bot.pathfinder;
  const usual = movements.scafoldingBlocks;
  movements.scafoldingBlocks = ["dirt", "cobbled_deepslate", "cobblestone"].map((name) => bot.registry.itemsByName[name].id);
  try {
    await withTowers(bot, async () => {
      while (bot.entity.position.y < y - 1) {
        const { x, y: from, z } = bot.entity.position;
        await travel(bot, new goals.GoalNear(x, Math.min(y, from + LIFT), z, 2), "the surface", LEG_MS);
        if (bot.entity.position.y <= from) break;
      }
    });
  } finally {
    movements.scafoldingBlocks = usual;
  }
}

// One stretch in the current direction, to come across something; turns when the way is blocked.
export async function wander(bot, what) {
  const to = heading(bot, bot.entity.position);
  try {
    await walkTo(bot, to.x, to.z, `new places, looking for ${what}`);
  } catch (error) {
    if (error instanceof Alarmed) throw error;
    bot.seekHeading = ((bot.seekHeading ?? 0) + 1) % HEADINGS.length;
  }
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
