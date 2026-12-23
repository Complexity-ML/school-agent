// Finding a block that is not around the bot, as a player would: look as far as the loaded world
// goes, then walk on to discover more of it.
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { headUnderWater, surface } from "./breath.js";
import { climbStraight } from "./climb.js";
import { depthOf, digGallery } from "./gallery.js";
import { fromTheGround, withTowers } from "./moves.js";
import { digDown } from "./shaft.js";
import { findKnown, oreVariants } from "./sight.js";
import { Alarmed, bestWeapon, damageOf, tooFarTonight, travel } from "./survival.js";

const { goals } = pathfinderPkg;

const NEAR = 32; // the bot can get there and dig in one trip
const FAR = 160; // from the surface down to the deepest ores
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

// Only when the plan has a strategy that brings the bot home at night: it would be called back on the way.
const NIGHT = "it is night, I stay near my house";
const stayTonight = (bot, spot) => Boolean(bot.strategies?.watches("farTonight")) && tooFarTonight(bot, spot);
function walkTo(bot, x, z, what) {
  if (stayTonight(bot, { x, z })) throw new Alarmed(`I put off the trip to ${what}: ${NIGHT}.`);
  return travel(bot, new goals.GoalNearXZ(x, z, 6), what, LEG_MS);
}

// Walks until one of the blocks `ids` is within NEAR. True when it is; false after LEGS legs.
export async function seek(bot, ids, what, shouldStop = () => false) {
  const find = (maxDistance) => findKnown(bot, { matching: ids, maxDistance }).find((p) => fromTheGround(bot, p));
  let blocked = false; // the way down
  for (let leg = 0; !find(NEAR); leg++) {
    if (leg === LEGS || shouldStop()) return false;
    // In sight, or seen while exploring. A place where nothing is left is forgotten.
    let seen = find(FAR);
    const known = seen ? null : bot.finds?.get(what);
    if (known && Math.hypot(known.x - bot.entity.position.x, known.z - bot.entity.position.z) < PLACE) bot.finds.forget(what);
    else if (known) seen = new Vec3(known.x, known.y, known.z);
    const from = bot.entity.position;
    if (seen && !blocked && Math.hypot(seen.x - from.x, seen.z - from.z) <= ABOVE) {
      blocked = !(await digDown(bot, seen.y + 2, `the ${what}`, shouldStop));
      if (!blocked) continue;
    }
    // An ore nobody has seen: walking around would not show it, digging does.
    if (!seen && depthOf(what) !== undefined) return digGallery(bot, what, () => Boolean(find(NEAR)), shouldStop);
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

// Exploring: never for the walk, always to find where something it needs is. What it sees is kept, and
// the harvests go straight there (seek). The land around the base is cut into squares: the next one is
// near the base and near the bot, so that it goes round instead of crossing its base each time.
const PLACE = 48;
export function nextPlace(base, { reached = [], missed = [] } = {}, from = base) {
  const seen = new Set(["0,0", ...reached, ...missed]);
  const way = ({ x, z }) => 2 * Math.hypot(x, z) + Math.hypot(base.x + x * PLACE - from.x, base.z + z * PLACE - from.z) / PLACE;
  for (let ring = 1; ; ring++) {
    const around = [];
    for (let x = -ring; x <= ring; x++) for (let z = -ring; z <= ring; z++) if (!seen.has(`${x},${z}`)) around.push({ x, z });
    const [best] = around.sort((a, b) => way(a) - way(b));
    if (best) return { key: `${best.x},${best.z}`, x: base.x + best.x * PLACE, z: base.z + best.z * PLACE };
  }
}

// What to look for, unless the card says otherwise.
const WANTED = "coal_ore, iron_ore, gold_ore, lapis_ore, diamond_ore";
const MISSES = 3; // places out of reach (sea, cliff) tried in one go
const ARMED = 4; // damage of the weakest weapon worth leaving with

// Why the bot should not leave yet, or null.
export function notReady(bot, { min_health = 16, min_food = 12 } = {}) {
  if (stayTonight(bot, { x: Infinity, z: 0 })) return NIGHT;
  if (damageOf(bestWeapon(bot)?.name) < ARMED) return "I need a sword or an axe first";
  if ((bot.health ?? 20) < min_health) return `I am hurt (health ${Math.round(bot.health)}/20)`;
  if ((bot.food ?? 20) < min_food) return "I am hungry";
  return null;
}

// Notes the nearest of each wanted block in sight. Returns the names seen for the first time.
function noteFinds(bot, memory, names) {
  const finds = { ...memory.get()?.finds };
  const found = [];
  for (const name of names) {
    const [at] = findKnown(bot, { matching: oreVariants(bot, name), maxDistance: FAR });
    if (!at || finds[name]) continue;
    finds[name] = { x: at.x, y: at.y, z: at.z };
    found.push(name);
  }
  if (found.length) memory.set({ ...memory.get(), finds });
  return found;
}

export async function explore(bot, memory, shouldStop = () => false, { look_for = WANTED, ...limits } = {}) {
  const names = String(look_for)
    .toLowerCase()
    .split(/[\s,;]+/)
    .filter(Boolean);
  const unknown = names.filter((name) => !oreVariants(bot, name).length);
  if (!names.length || unknown.length) throw new Error(`I don't know what to look for: ${unknown.join(", ") || "nothing given"}.`);
  const wanted = () => names.filter((name) => !memory.get()?.finds?.[name]);
  noteFinds(bot, memory, names);
  if (!wanted().length) return `I already know where to find ${names.join(", ")}: no need to explore.`;
  const reason = notReady(bot, limits);
  if (reason) return `I will explore later: ${reason}.`;
  const base = memory.get()?.origin ?? memory.get()?.explored?.base ?? bot.entity.position.floored();
  const goal = wanted()[0];
  for (let miss = 0; miss < MISSES && !shouldStop(); miss++) {
    const known = memory.get()?.explored ?? { base: { x: base.x, y: base.y, z: base.z }, reached: [], missed: [] };
    const place = nextPlace(base, known, bot.entity.position);
    const note = (list) => memory.set({ ...memory.get(), explored: { ...known, [list]: [...known[list], place.key] } });
    try {
      await walkTo(bot, place.x, place.z, `a new place, looking for ${goal}`);
    } catch (error) {
      if (error instanceof Alarmed) throw error;
      note("missed");
      continue;
    }
    note("reached");
    const found = noteFinds(bot, memory, names);
    const news = found.length ? `I found ${found.join(", ")}` : `no ${goal} here`;
    return `Explored a new place at ${Math.round(place.x)} ${Math.round(place.z)} (${known.reached.length + 1} so far), looking for ${goal}: ${news}.`;
  }
  throw new Error("The places around are out of reach (water, cliffs): I will try others next time.");
}

// Back up from a mine: straight up, on a pillar of what was dug on the way down.
const LIFT = 12;
export async function climbTo(bot, y) {
  if (await climbStraight(bot, y)) return;
  const { movements } = bot.pathfinder;
  const usual = movements.scafoldingBlocks;
  movements.scafoldingBlocks = ["dirt", "cobbled_deepslate", "cobblestone"].map((name) => bot.registry.itemsByName[name].id);
  try {
    await withTowers(bot, async () => {
      while (bot.entity.position.y < y - 1) {
        if (headUnderWater(bot)) await surface(bot); // a lake: up by swimming, the path finder sinks in it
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
