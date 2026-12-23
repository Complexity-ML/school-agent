// Survival helpers: choosing the right tool, picking up drops, crafting, eating,
// and the self-defence reflex. Messages are written for students: when something is
// impossible the bot says why ("I need a pickaxe to mine stone").
import { headUnderWater } from "./breath.js";
import { ontoLedge } from "./climb.js";
import { reaches, recoverMs } from "./fight.js";
import pathfinderPkg from "mineflayer-pathfinder";
import { digsLeft } from "./gallery.js";
import { canSmelt } from "./smelt.js";
import { familyOf, familyTotals, isA, isFamily, variants } from "./families.js";

const { goals } = pathfinderPkg;

const TIERS = ["netherite", "diamond", "iron", "stone", "golden", "wooden"];
const TOOL_FOR = { pickaxe: "pickaxe", axe: "axe", shovel: "shovel", hoe: "hoe" };
const HOSTILE = new Set([
  "zombie",
  "husk",
  "drowned",
  "skeleton",
  "stray",
  "spider",
  "cave_spider",
  "creeper",
  "witch",
  "slime",
  "phantom",
  "pillager",
  "vindicator",
  "zombie_villager",
  "silverfish",
]);
const FOODS = [
  "cooked_beef",
  "cooked_porkchop",
  "cooked_mutton",
  "cooked_chicken",
  "cooked_rabbit",
  "cooked_salmon",
  "cooked_cod",
  "bread",
  "baked_potato",
  "golden_carrot",
  "apple",
  "carrot",
  "melon_slice",
  "sweet_berries",
  "cookie",
  "beef",
  "porkchop",
  "mutton",
  "rabbit",
  "chicken",
  "potato",
  "rotten_flesh", // last resort: it feeds a little, better than starving
];

const tier = (name) => {
  const i = TIERS.findIndex((t) => name.startsWith(`${t}_`));
  return i === -1 ? TIERS.length : i;
};

// The kind of tool a block wants, from minecraft-data's material ("mineable/pickaxe").
export function toolKind(block) {
  // Ores and metal blocks are classed by what is too weak for them: they are all for a pickaxe.
  if (String(block.material).startsWith("incorrect_for_")) return "pickaxe";
  const kind = String(block.material ?? "").split("/")[1];
  return TOOL_FOR[kind] ?? null;
}

// Same class, same mistake in the game data: it has no pickaxe speed for them, and the bot dug an ore
// four times longer than the game asks.
export function fixOreSpeeds({ materials }) {
  for (const name of Object.keys(materials)) if (name.startsWith("incorrect_for_")) materials[name] = materials["mineable/pickaxe"];
}

// Equips the best tool for a block. Returns an explanation if the block cannot be
// harvested with what the bot carries (it would break but drop nothing).
export async function equipFor(bot, block) {
  if (bot.game?.gameMode === "creative") return null;
  // Any sword cuts it in one blow (https://minecraft.wiki/w/Bamboo).
  const sword = /^bamboo(_sapling)?$/.test(block.name) && bot.inventory.items().find((i) => i.name.endsWith("_sword"));
  if (sword) return void (await bot.equip(sword, "hand")) ?? null;
  const kind = toolKind(block);
  const tools = bot.inventory
    .items()
    .filter((i) => kind && i.name.endsWith(`_${kind}`))
    .sort((a, b) => tier(a.name) - tier(b.name));
  const best = tools.find((t) => block.canHarvest(t.type)) ?? tools[0];
  if (best) await bot.equip(best, "hand");
  if (!block.canHarvest(best?.type ?? null)) {
    const needs = kind ? `a better ${kind}` : "the right tool";
    return tools.length ? `I need ${needs} to mine ${block.name}.` : `I need a ${kind ?? "tool"} to mine ${block.name}.`;
  }
  return null;
}

// The tool for what is dug on the way. pathfinder takes the bag's first item when they are all as fast
// (dirt without a shovel): the hand went from pickaxe to meat to sword. Here it only changes to go faster.
export function steadyTool(bot, block) {
  const time = (item) => block.digTime(item?.type ?? null, false, false, false, [], bot.entity.effects);
  const tools = bot.inventory.items().filter((i) => damageOf(i.name) > 1 && !i.name.endsWith("_sword"));
  const best = tools.sort((a, b) => time(a) - time(b))[0] ?? null;
  const held = bot.heldItem;
  return tools.some((t) => t.type === held?.type) && time(held) <= time(best) ? held : best;
}

// The tool a block asks for when the bot has none good enough: known before going to look for it.
export function lacksTool(bot, block) {
  if (bot.game?.gameMode === "creative" || !block.harvestTools) return null;
  if (bot.inventory.items().some((i) => block.harvestTools[i.type])) return null;
  const names = Object.keys(block.harvestTools).map((id) => bot.registry.items[id]?.name ?? "");
  const weakest = names.filter((n) => !n.startsWith("golden_")).sort((a, b) => tier(b) - tier(a))[0];
  return `I need a ${weakest} or better to mine ${block.name}.`;
}

// Walks over the items dropped near a position so the bot picks them up.
export async function collectDrops(bot, position, radius = 5) {
  const near = (e) => e?.name === "item" && e.position.distanceTo(position) <= radius;
  // pong: the server spawns the block's own drop at its center a tick after it breaks;
  // other drops nearby (dirt dug on the way) must not end the wait early
  const center = position.offset(0.5, 0.5, 0.5);
  const fromBlock = (e) => near(e) && e.position.distanceTo(center) <= 1;
  await waitFor(bot, "itemDrop", (e) => (e ? fromBlock(e) : Object.values(bot.entities).some(fromBlock)), 1500);
  const drops = Object.values(bot.entities).filter(near);
  for (const drop of drops.slice(0, 8)) {
    if (!bot.entities[drop.id]) continue; // already picked up
    if (bot.blockAt?.(drop.position.offset(0, -0.5, 0))?.name.endsWith("_leaves")) continue; // stuck in a tree: not worth a climb
    const picked = waitFor(bot, "playerCollect", (collector, collected) => collector?.id === bot.entity.id && collected?.id === drop.id, 4000);
    try {
      await travel(bot, new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.5), "the drop", 8000);
    } catch {
      continue; // unreachable drop: leave it
    }
    await picked; // pong: the server says the bot picked it up (or it timed out)
  }
}

// Item name -> count, a snapshot of the inventory.
export function inventoryCounts(bot) {
  const counts = new Map();
  for (const i of bot.inventory.items()) counts.set(i.name, (counts.get(i.name) ?? 0) + i.count);
  return counts;
}

// The bot after an action, as data a card condition can test: input.inventory.log < 10.
export function botState(bot) {
  const p = bot.entity?.position;
  const counts = inventoryCounts(bot);
  return {
    inventory: { ...Object.fromEntries(counts), ...familyTotals(counts) },
    health: Math.round(bot.health ?? 0),
    food: bot.food ?? 0,
    position: p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null,
    sensors: sensors(bot),
  };
}

// Sensors: what the bot perceives, read without acting (0 tokens). Every bot card carries them in
// its output and the engine reads them for any Condition that has none, so a rule can test
// `input.sensors.hungry == true`, `input.sensors.enemyDistance < 8`... Strategies use them too.
export const ENEMY_RADIUS = 16;
export const DANGER_DISTANCE = 12;
const REFUGE_DISTANCE = 96;
const NIGHT_RANGE = 64; // how far from its house the bot goes at night

// At night, on the surface, the bot stays around its house: far away, nothing protects it. Underground
// the night changes nothing. `spot`: where it wants to go, or where it is.
const UNDERGROUND = 12;
export function tooFarTonight(bot, spot = bot.entity?.position) {
  const home = bot.home?.();
  if (!home || !spot || !isNight(bot) || bot.entity.position.y < home.origin.y - UNDERGROUND) return false;
  return Math.hypot(spot.x - home.origin.x, spot.z - home.origin.z) > NIGHT_RANGE;
}

// The finished house, when it is close enough to run to.
export function refuge(bot) {
  const home = bot.home?.();
  const p = bot.entity?.position;
  return home && p && Math.hypot(p.x - home.origin.x, p.y - home.origin.y, p.z - home.origin.z) < REFUGE_DISTANCE ? home : null;
}

// Are the monsters around stronger than the bot? Neither the night nor a lone zombie stops the work:
// it fights and carries on. Its strength is how many zombies it can take on, from its health and what
// its best weapon does: not even one with bare hands, three with a stone sword.
// It gives them a fight first: it hides once it is losing, or at once from one and a half times its strength.
const LOSING = 14;
const LOW = 10; // a zombie takes three hearts at a blow or two: below this, no more fighting on the ground
const OVERWHELMED = 1.5;
const ZOMBIES_PER_DAMAGE = 0.7;
const FIGHT_RADIUS = 8;
const STRONG_FOES = {
  creeper: 2,
  skeleton: 2,
  stray: 2,
  bogged: 2,
  witch: 2,
  cave_spider: 2,
  vindicator: 3,
  evoker: 4,
  piglin_brute: 4,
  ravager: 6,
  warden: 20,
};
const FRAIL = 8;
const isNight = (bot) => (bot.time?.timeOfDay ?? 0) >= 13000 && bot.time.timeOfDay < 23000; // when monsters spawn

// Too weak for the night: the next monster could be the last. With its house near, it waits there to
// heal, or for the morning when it has nothing to eat.
export const frailAtNight = (bot) => isNight(bot) && (bot.health ?? 20) <= FRAIL && Boolean(refuge(bot));

const threat = (bot, radius) => hostilesNear(bot, radius).reduce((n, e) => n + (STRONG_FOES[e.name] ?? 1), 0);
const strengthOf = (bot) => ((bot.health ?? 20) / 20) * ZOMBIES_PER_DAMAGE * damageOf(bestWeapon(bot)?.name);

// May it leave its shelter? Only when it can beat everything that waits outside, or it would be back
// in a moment.
export const canGoOut = (bot) => !outmatched(bot) && threat(bot, ENEMY_RADIUS) <= strengthOf(bot);

export function outmatched(bot) {
  if (!bot.entity?.position) return false;
  if (frailAtNight(bot)) return true;
  const foes = threat(bot, FIGHT_RADIUS);
  if (!foes) return false;
  const health = bot.health ?? 20;
  const strength = strengthOf(bot);
  return health < LOW || foes > OVERWHELMED * strength || (health <= LOSING && foes > strength);
}

const NOWHERE = 999;
const KINDS = {
  zombies: new Set(["zombie", "husk", "drowned", "zombie_villager"]),
  archers: new Set(["skeleton", "stray", "bogged", "pillager"]),
  spiders: new Set(["spider", "cave_spider"]),
  creepers: new Set(["creeper"]),
};
export const BUILDING = ["dirt", "cobblestone", "planks"]; // what it shelters with

const carries = (bot, name) =>
  typeof bot.inventory?.items === "function" ? bot.inventory.items().reduce((n, i) => n + (i.name === name ? i.count : 0), 0) : 0;
const carried = (bot) => bot.inventory?.items?.() ?? [];
// What a pickaxe can mine (https://minecraft.wiki/w/Mining): 1 stone and coal, 2 iron and lapis, 3 gold and diamond.
const PICKAXES = { wooden_pickaxe: 1, golden_pickaxe: 1, stone_pickaxe: 2, iron_pickaxe: 3, diamond_pickaxe: 4, netherite_pickaxe: 4 };
const OFF_HAND = 45;
export const shieldOf = (bot) => [bot.inventory?.slots?.[OFF_HAND], ...(bot.inventory?.items?.() ?? [])].find((i) => i?.name === "shield");

export function sensors(bot) {
  const time = bot.time?.timeOfDay ?? 0;
  const night = isNight(bot);
  const foes = bot.entity?.position ? hostilesNear(bot, ENEMY_RADIUS) : [];
  const away = (e) => (e ? Math.round(e.position.distanceTo(bot.entity.position)) : NOWHERE);
  const enemyDistance = Math.min(99, away(foes[0]));
  const near = foes.filter((e) => e.position.distanceTo(bot.entity.position) <= DANGER_DISTANCE);
  const count = (kind) => near.filter((e) => KINDS[kind].has(e.name)).length;
  const health = Math.round(bot.health ?? 20);
  const food = bot.food ?? 20;
  const home = bot.home?.();
  return {
    night,
    time: Math.round(time),
    enemy: foes[0]?.name ?? "none",
    enemyDistance,
    monsters: near.length,
    zombies: count("zombies"),
    archers: count("archers"),
    spiders: count("spiders"),
    creepers: count("creepers"),
    creeperDistance: away(foes.find((e) => e.name === "creeper")),
    armed: Boolean(bestWeapon(bot)),
    blocks:
      typeof bot.inventory?.items === "function" ? bot.inventory.items().reduce((n, i) => n + (BUILDING.some((b) => isA(i.name, b)) ? i.count : 0), 0) : 0,
    arrows: carries(bot, "bow") ? carries(bot, "arrow") : 0,
    hasShield: Boolean(shieldOf(bot)),
    pickaxe: Math.max(0, ...carried(bot).map((i) => PICKAXES[i.name] ?? 0)),
    digs: digsLeft(bot),
    canSmelt: canSmelt(bot),
    sheltered: Boolean(bot.sheltered),
    health,
    hurt: health <= 10,
    food,
    hungry: food < 14,
    oxygen: bot.oxygenLevel ?? 20,
    inWater: Boolean(bot.entity?.isInWater),
    underwater: Boolean(bot.blockAt) && headUnderWater(bot),
    onFire: Boolean((bot.entity?.metadata?.[0] ?? 0) & 0x01),
    inventoryFull: typeof bot.inventory?.emptySlotCount === "function" ? bot.inventory.emptySlotCount() === 0 : false,
    atHome: Boolean(home && bot.entity?.position && insideBox(bot.entity.position, home)),
    homeDistance: home && bot.entity?.position ? Math.round(Math.hypot(bot.entity.position.x - home.origin.x, bot.entity.position.z - home.origin.z)) : NOWHERE,
    farTonight: tooFarTonight(bot),
    odds: bot.entity?.position ? Math.round((10 * threat(bot, FIGHT_RADIUS)) / Math.max(0.1, strengthOf(bot))) / 10 : 0,
    danger: outmatched(bot),
    move: bot.lastTrip?.status ?? "idle",
  };
}

function insideBox(p, { origin, width, depth }) {
  return p.x >= origin.x && p.x < origin.x + width && p.z >= origin.z && p.z < origin.z + depth && Math.abs(p.y - origin.y) < 3;
}

// The strategy whose rule holds now, among those School Agent armed. Null while one is being played.
export const strategyNow = (bot) => (bot.strategies && bot.entity?.position && !bot.strategies.current ? bot.strategies.match(sensors(bot)) : null);

// Alarm: what must interrupt a long action (a harvest, a build, a trip) right now. The action stops
// and says why; the strategy is played before the next one.
export function alarm(bot) {
  const strategy = strategyNow(bot);
  if (strategy) return `my strategy applies (${strategy.when})`;
  if ((bot.oxygenLevel ?? 20) <= 6) return "I am running out of air";
  if ((bot.entity?.metadata?.[0] ?? 0) & 0x01) return "I am on fire";
  return null;
}

// What the inventory gained since a snapshot, as "3 cobblestone, 2 dirt".
export function gainedSince(bot, before) {
  return [...inventoryCounts(bot)]
    .map(([name, n]) => [name, n - (before.get(name) ?? 0)])
    .filter(([, n]) => n > 0)
    .map(([name, n]) => `${n} ${name}`)
    .join(", ");
}

// Crafts an item, using or placing a crafting table when the recipe needs one.
export async function craft(bot, itemName, count = 1) {
  if (isFamily(itemName)) return craftFamily(bot, itemName, count);
  await settle(bot);
  const item = bot.registry.itemsByName[itemName];
  if (!item) throw new Error(`Unknown item "${itemName}".`);
  const tableId = bot.registry.blocksByName.crafting_table.id;

  let table = null;
  let recipe = bot.recipesFor(item.id, null, 1, null)[0];
  if (!recipe) {
    table = bot.findBlock({ matching: tableId, maxDistance: 32 });
    if (!table) {
      const carried = bot.inventory.items().find((i) => i.name === "crafting_table");
      if (carried) {
        table = await placeWithRoom(bot, carried);
        if (!table) throw new Error("I carry a crafting table but there is no free spot within reach to place it.");
      } else if (itemName !== "crafting_table" && bot.recipesFor(item.id, null, 1, true)[0]) {
        // Only the table is missing: make one, as a player starting from nothing would. Its 4 planks
        // come from a log when there is one, to keep enough of them for the item itself.
        await craftFamily(bot, "planks", 4).catch(() => {});
        await craft(bot, "crafting_table");
        return craft(bot, itemName, count);
      }
    }
    if (table) recipe = bot.recipesFor(item.id, null, 1, table)[0];
  }
  if (!recipe) throw new Error(missingIngredients(bot, item, Boolean(table)));

  if (table) await travel(bot, new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2), "the crafting table");
  const before = countOf(bot, item.id);
  const times = Math.max(1, Math.ceil(count / recipe.result.count));
  for (let i = 0; i < times; i++) {
    const had = countOf(bot, item.id);
    const next = await craftOnce(bot, item, table);
    if (!next) break;
    const expected = had + next.result.count;
    // pong: the server's slot updates show the crafted items in the inventory
    await waitFor(bot.inventory, "updateSlot", () => countOf(bot, item.id) >= expected);
  }
  // The server's update can come late: wait for it before calling the craft a failure.
  await waitFor(bot.inventory, "updateSlot", () => countOf(bot, item.id) > before, 5000);
  const made = countOf(bot, item.id) - before;
  if (made <= 0) throw new Error(missingIngredients(bot, item, Boolean(table)));
  return `Crafted ${made} ${itemName}.`;
}

// One craft. An item picked up while clicking can make the server refuse a click and leave ingredients
// on the cursor: put everything back and try again. Returns the recipe, or null without ingredients.
const CRAFT_TRIES = 3;
async function craftOnce(bot, item, table) {
  for (let attempt = 1; ; attempt++) {
    const recipe = bot.recipesFor(item.id, null, 1, table)[0];
    if (!recipe) return null;
    const had = countOf(bot, item.id);
    let failure = "the server ignored it";
    bot.crafting = true;
    try {
      await bot.craft(recipe, 1, table ?? undefined);
    } catch (error) {
      failure = error.message;
    } finally {
      bot.crafting = false;
      if (bot.currentWindow) bot.closeWindow(bot.currentWindow); // the craft failed half way
      await settle(bot);
    }
    // Only the bag tells: a refused click raises no error, and an error can come after the item was made.
    if (await waitFor(bot.inventory, "updateSlot", () => countOf(bot, item.id) > had, 1500)) return recipe;
    if (attempt === CRAFT_TRIES) throw new Error(`I could not craft ${item.name} after ${CRAFT_TRIES} tries (${failure}).`);
  }
}

// "planks" or "door": whatever wood the bot has, moving on to the next one when it runs out.
async function craftFamily(bot, family, count) {
  const made = [];
  let left = count;
  while (left > 0) {
    const name = variants(bot.registry.itemsByName, family).find((n) => bot.recipesFor(bot.registry.itemsByName[n].id, null, 1, true)[0]);
    if (!name) break;
    const before = inventoryCounts(bot).get(name) ?? 0;
    await craft(bot, name, left);
    const n = (inventoryCounts(bot).get(name) ?? 0) - before;
    made.push(`${n} ${name}`);
    left -= n;
  }
  if (!made.length) throw new Error(`I can't craft ${family} yet: I'm missing ${family === "door" ? "6 planks of the same wood" : "a log"}.`);
  return `Crafted ${made.join(", ")}.`;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Ping/pong with the world: resolves when the server's own events make check() true,
// instead of guessing a delay. Resolves false on timeout.
// A trip with a time limit. An unreachable goal (bot on a roof, target behind water) can keep the
// pathfinder searching for ever, and since actions take turns that would freeze every other card.
export const TRAVEL_MS = 30000;
// Server teleports in a row with no progress: the server refuses every move.
export const PUSHBACK_LIMIT = 20;

// The server refuses the bot's moves and puts it back every tick. Seen in a one-block-wide tunnel:
// the pathfinder cuts a corner diagonally, mineflayer's physics slides along the corner block at head
// height, the server counts it as walking into that block. Caught by travel(), which retries carefully.
export class PushedBack extends Error {}
// An alarm (enemy close, low health...) stopped the trip.
export class Alarmed extends Error {}

// Right after a (re)connection the chunks around the bot are not loaded yet: it sees no block, its
// physics waits, and the server keeps putting it back. Moving only makes sense once they are there.
export async function worldReady(bot, timeoutMs = 10000) {
  if (!bot.blockAt || bot.blockAt(bot.entity.position)) return;
  let timer;
  await Promise.race([bot.waitForChunksToLoad(), new Promise((r) => (timer = setTimeout(r, timeoutMs)))]);
  clearTimeout(timer);
}

// Where a pathfinder goal points to, for the camera overlay (GoalNear/GoalBlock: x y z; GoalLookAtBlock: pos;
// GoalNearXZ has no height: `level` instead).
function goalSpot(goal, level) {
  const g = goal?.goal ?? goal; // GoalInvert wraps another goal
  const p = g?.pos ?? (Number.isFinite(g?.x) ? g : null);
  return p ? { x: Math.floor(p.x), y: Math.floor(p.y ?? level), z: Math.floor(p.z) } : null;
}

// Movement sensor: how the last trip went ("arrived", "pushed back, retried", "pushed back",
// "too long", "no path"), so a card or a student can see why the bot did not get there.
function noteTrip(bot, status, what) {
  bot.lastTrip = { status, what, at: Date.now() };
}

// options.watch: stop on an alarm (default). Hiding from danger sets it to false.
export async function travel(bot, goal, what, timeoutMs = TRAVEL_MS, { watch = true } = {}) {
  bot.lastTrip = { status: "moving", what, at: Date.now(), target: goalSpot(goal, bot.entity?.position.y) };
  try {
    await travelOnce(bot, goal, what, timeoutMs, watch);
    noteTrip(bot, bot.lastTrip?.retried ? "pushed back, retried" : "arrived", what);
  } catch (error) {
    const status =
      error instanceof Alarmed ? "interrupted" : error instanceof PushedBack ? "pushed back" : /within/.test(error.message) ? "too long" : "no path";
    noteTrip(bot, status, what);
    throw error;
  }
}

async function travelOnce(bot, goal, what, timeoutMs, watch) {
  await bot.surfacing; // breathing first
  await worldReady(bot);
  try {
    return await trip(bot, goal, what, timeoutMs, watch);
  } catch (error) {
    if (!(error instanceof PushedBack)) throw error;
    bot.lastTrip = { ...bot.lastTrip, retried: true };
    await worldReady(bot);
    if (bot.entity?.isInWater) await ontoLedge(bot, undefined, bot.lastTrip.target);
    else await clearAhead(bot);
    // Careful retry: no diagonal moves (no corner cutting) and no sprint (no overshoot).
    const normal = bot.pathfinder.movements;
    const careful = Object.assign(Object.create(Object.getPrototypeOf(normal)), normal, { allowSprinting: false });
    careful.getMoveDiagonal = () => {};
    bot.pathfinder.setMovements(careful);
    try {
      return await trip(bot, goal, what, timeoutMs, watch);
    } finally {
      bot.pathfinder.setMovements(normal);
    }
  }
}

// Blocked in front, a player breaks what is in the way and walks on. The cells the body touches, at the
// feet and at the head, where it is looking. Never its house, a door, or what holds water back.
const WIDE = 0.3;
export async function clearAhead(bot) {
  const { movements } = bot.pathfinder ?? {};
  if (!movements?.safeToBreak || bot.targetDigBlock || bot.placing) return false;
  const { position, yaw } = bot.entity;
  const [x, z] = [-Math.sin(yaw), -Math.cos(yaw)];
  const seen = new Set();
  for (const up of [1, 0])
    for (const side of [0, WIDE, -WIDE]) {
      const cell = position.offset(x * 0.7 - z * side, up + 0.1, z * 0.7 + x * side).floored();
      const block = bot.blockAt(cell);
      if (seen.has(cell.toString()) || block?.boundingBox !== "block" || !movements.safeToBreak(block)) continue;
      seen.add(cell.toString());
      if (movements.exclusionAreasBreak.some((cost) => cost(block) > 0)) continue;
      if (
        await digBlock(bot, block).then(
          () => true,
          () => false,
        )
      )
        return true;
    }
  return false;
}

const CLEARED = 3; // blocks broken in the way, per trip
const AFLOAT_MS = 5000;
// How far it went, up and down aside: bobbing against a shore looked like a walk, and it stayed there for ever.
export const across = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const STUCK_MS = 6000; // working out a long way can take 5 s without a step
function trip(bot, goal, what, timeoutMs, watch = true) {
  return new Promise((resolve, reject) => {
    const watcher = watch
      ? setInterval(() => {
          const reason = alarm(bot);
          if (reason) end(new Alarmed(`I stopped on the way to ${what}: ${reason}.`));
        }, 500)
      : null;
    // Standing still without digging: the path leads nowhere. Better give up now than wait for the time limit.
    let last = null;
    let movedAt = Date.now();
    let cleared = 0;
    let clearing = false;
    let shore = null; // where it was last seen going forward
    let shoreAt = Date.now();
    const giveUp = () => end(new Error(`I got stuck on the way to ${what}${path ? ` (last path: ${path})` : ""}.`));
    const stuck = setInterval(() => {
      const here = bot.entity?.position;
      if (!here || !shore || !bot.entity.isInWater || bot.surfacing || bot.targetDigBlock || across(here, shore) > 1) {
        shore = here?.clone();
        shoreAt = Date.now();
      } else if (Date.now() - shoreAt > AFLOAT_MS) return end(new PushedBack(`I am afloat and cannot get out of the water on the way to ${what}.`));
      if (!here || !last || clearing || bot.targetDigBlock || here.distanceTo(last) > 0.3) {
        last = here?.clone();
        movedAt = Date.now();
      } else if (Date.now() - movedAt > STUCK_MS) {
        if (cleared++ >= CLEARED) return giveUp();
        clearing = true;
        clearAhead(bot)
          .then((done) => done || giveUp())
          .finally(() => (clearing = false));
      }
    }, 250);
    let path = "";
    let pushedBack = 0;
    let spot = null;
    const onPath = (r) => (path = `${r.status}, ${r.path.length} steps`);
    // Teleported back to the very same spot again and again: no progress at all.
    const onPushedBack = () => {
      const here = bot.entity.position.clone();
      pushedBack = spot && here.distanceTo(spot) < 0.01 ? pushedBack + 1 : 1;
      spot = here;
      if (pushedBack >= PUSHBACK_LIMIT) end(new PushedBack(`The server keeps pushing me back on the way to ${what}.`));
    };
    const timer = setTimeout(
      () => end(new Error(`I could not reach ${what} within ${Math.round(timeoutMs / 1000)} s${path ? ` (last path: ${path})` : ""}.`)),
      timeoutMs,
    );
    let done = false;
    function end(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(watcher);
      clearInterval(stuck);
      bot.removeListener?.("path_update", onPath);
      bot.removeListener?.("forcedMove", onPushedBack);
      if (error) {
        // setGoal(null), not stop(): stop() with no path in progress leaves a flag that
        // makes the next trip stop at once (mineflayer-pathfinder 2.4.5).
        bot.pathfinder.setGoal(null);
        reject(error);
      } else resolve();
    }
    bot.on?.("path_update", onPath);
    bot.on?.("forcedMove", onPushedBack);
    bot.pathfinder.goto(goal).then(
      () => end(),
      (error) => end(error),
    );
  });
}

// Water counts as a block one can break, 100 times harder than dirt: where a block had been flooded, the
// bot scraped at the water for minutes and sank. Whoever asks, there is nothing left to dig there.
export function neverDigWater(bot) {
  const dig = bot.dig;
  bot.dig = async (block, ...rest) => {
    const now = block?.position ? bot.blockAt(block.position) : block;
    if (now && /^(water|lava|bubble_column|air|cave_air)$/.test(now.name)) return;
    return dig(block, ...rest);
  };
}

// Digging with a time limit: if the server cancels the dig (block out of reach, changed meanwhile)
// mineflayer can wait for ever. The limit is the block's own dig time plus a margin.
// The tool is taken here, not before walking: on the way the hand may have changed (dirt to fill a gap).
// And feet on the ground first: digging in mid-air takes five times longer.
export async function digBlock(bot, block) {
  await bot.surfacing;
  await bot.meal?.catch(() => {});
  if (toolKind(block)) await equipFor(bot, block);
  for (let i = 0; i < 20 && bot.entity?.onGround === false && !bot.entity.isInWater; i++) await sleep(50);
  const dig = bot.dig(block);
  dig.catch(() => {});
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(
      () => {
        bot.stopDigging();
        reject(new Error(`I could not break the ${block.name}.`));
      },
      bot.digTime(block) + 5000,
    );
  });
  try {
    await Promise.race([dig, limit]);
  } finally {
    clearTimeout(timer);
  }
}

export function waitFor(emitter, event, check, timeoutMs = 2500) {
  return new Promise((resolve) => {
    if (check()) return resolve(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    function onEvent(...args) {
      if (check(...args)) finish(true);
    }
    function finish(ok) {
      clearTimeout(timer);
      emitter.removeListener(event, onEvent);
      resolve(ok);
    }
    emitter.on(event, onEvent);
  });
}

function countOf(bot, id) {
  return bot.inventory
    .items()
    .filter((i) => i.type === id)
    .reduce((s, i) => s + i.count, 0);
}

// Ready signal from the server. The server handles packets in order, so its answer to
// a ping arrives after it has processed everything sent before (the craft clicks) and
// sent the resulting inventory updates. No guessed delays.
let pingId = 0;
// Resolves true when the server answered the ping (pong), false after timeoutMs.
export function serverReady(bot, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const id = ++pingId;
    const timer = setTimeout(() => done(false), timeoutMs);
    function onPong(packet) {
      const got = Array.isArray(packet.id) ? packet.id[1] : Number(packet.id);
      if (got === id) done(true);
    }
    function done(answered) {
      clearTimeout(timer);
      bot._client.removeListener("ping_response", onPong);
      resolve(answered);
    }
    bot._client.on("ping_response", onPong);
    bot._client.write("ping_request", { id: [0, id] });
  });
}

// After a craft: wait for the server (pong), then put back what is on the cursor and
// anything left in the 2x2 crafting grid (slots 0-4). The cursor is known thanks to
// our Mineflayer patch (patches/mineflayer+*.patch), which handles set_cursor_item.
async function settle(bot) {
  await serverReady(bot);
  const free = () => {
    for (let i = 9; i <= 44; i++) if (!bot.inventory.slots[i]) return i;
    return null;
  };
  for (let tries = 0; bot.inventory.selectedItem && tries < 3; tries++) {
    const slot = free();
    if (slot === null) break;
    await bot.clickWindow(slot, 0, 0); // drop the cursor's items into a free slot
    await waitFor(bot, "cursorItemChanged", () => !bot.inventory.selectedItem, 1500); // pong: cursor empty
  }
  for (const slot of [0, 1, 2, 3, 4]) {
    if (!bot.inventory.slots[slot]) continue;
    try {
      await bot.clickWindow(slot, 0, 1); // shift-click: back to the inventory
    } catch {
      // ignore
    }
  }
  await serverReady(bot);
}

// Of all the recipes for an item (oak or spruce planks...), the one closest to what the bot has.
const USUAL_INGREDIENTS = new Set(["cobblestone", "oak_planks", "oak_log"]);

function missingIngredients(bot, item, hasTable) {
  const recipes = bot.recipesAll(item.id, null, true);
  if (!recipes.length) return `There is no crafting recipe for ${item.name}.`;
  const lacks = (recipe) => {
    const need = {};
    for (const d of recipe.delta) if (d.count < 0) need[d.id] = (need[d.id] ?? 0) - d.count;
    return Object.entries(need)
      .map(([id, n]) => [bot.registry.items[id]?.name ?? id, n - countOf(bot, Number(id))])
      .filter(([, lack]) => lack > 0);
  };
  // on a tie, name the usual variant (cobblestone rather than cobbled_deepslate)
  const unusual = (recipe) => recipe.delta.filter((d) => d.count < 0 && !USUAL_INGREDIENTS.has(bot.registry.items[d.id]?.name)).length;
  const total = (lack) => lack.reduce((s, [, n]) => s + n, 0);
  const best = recipes
    .map((recipe) => ({ lack: lacks(recipe), unusual: unusual(recipe) }))
    .sort((a, b) => total(a.lack) - total(b.lack) || a.unusual - b.unusual)[0].lack;
  const any = recipes[0];
  // "2 planks" rather than "2 oak_planks" when another wood would do as well
  const names = new Set(recipes.flatMap((r) => r.delta.filter((d) => d.count < 0).map((d) => bot.registry.items[d.id]?.name ?? "")));
  const anyWood = (family) => family && [...names].filter((n) => isA(n, family)).length > 1;
  const missing = best.map(([name, n]) => `${n} ${anyWood(familyOf(name)) ? familyOf(name) : name}`);
  if (missing.length) return `I can't craft ${item.name} yet: I'm missing ${missing.join(", ")}.`;
  if (any.requiresTable && !hasTable) return `I need a crafting table to make ${item.name}.`;
  return `I can't craft ${item.name} right now.`;
}

// Right-clicking one of these opens or toggles it instead of placing the block in hand.
const REACTS =
  /(crafting_table|furnace|smoker|chest|barrel|shulker_box|hopper|dispenser|dropper|anvil|loom|grindstone|stonecutter|lectern|lever|_table|_door|_trapdoor|_fence_gate|_button|_bed)$/;
export const canLeanOn = (block) => block?.boundingBox === "block" && !REACTS.test(block.name);

// While a window is open on the server, it stops sending inventory updates: the bot would no longer
// see what it picks up. Only craft() and smelt() use windows, so any other one is closed at once.
export function closeStrayWindows(bot) {
  bot.on("windowOpen", (window) => {
    if (!bot.crafting) bot.closeWindow(window);
  });
}

// Places a block from the inventory on a free spot next to the bot (ground, hill, tree top...).
// Returns the placed block, or null when no spot within reach is free.
export async function placeNearby(bot, item) {
  // One hand for both: without this a bite and a crafting table kept taking it from each other.
  await bot.meal?.catch(() => {});
  bot.placing = true;
  try {
    return await placeOnFreeSpot(bot, item);
  } finally {
    bot.placing = false;
  }
}

async function placeOnFreeSpot(bot, item) {
  const feet = bot.entity.position.floored();
  const head = feet.offset(0, 1, 0);
  const free = (block) => block && !block.name.includes("water") && !block.name.includes("lava") && (block.boundingBox === "empty" || block.name === "snow");
  const spots = [];
  for (let dy = -2; dy <= 1; dy++)
    for (let dx = -2; dx <= 2; dx++)
      for (let dz = -2; dz <= 2; dz++) {
        const target = feet.offset(dx, dy, dz);
        if (target.equals(feet) || target.equals(head)) continue;
        const below = bot.blockAt(target.offset(0, -1, 0));
        if (!canLeanOn(below) || below.name === "snow" || !free(bot.blockAt(target))) continue;
        if (bot.entity.position.distanceTo(target.offset(0.5, 0.5, 0.5)) > 4) continue;
        spots.push(target);
      }
  // closest first, at the bot's own level before above or below
  spots.sort((a, b) => Math.abs(a.y - feet.y) - Math.abs(b.y - feet.y) || a.distanceTo(feet) - b.distanceTo(feet));
  for (const target of spots) {
    const here = bot.blockAt(target);
    // a snow layer is solid for mineflayer: clear it first, it breaks at once
    if (here.name === "snow") await digBlock(bot, here);
    const now = bot.inventory.items().find((i) => i.name === item.name); // its slot may have changed
    if (!now) return null;
    await bot.equip(now, "hand");
    try {
      await bot.placeBlock(bot.blockAt(target.offset(0, -1, 0)), { x: 0, y: 1, z: 0 });
    } catch {
      continue;
    }
    const placed = bot.blockAt(target);
    if (placed?.name === item.name) return placed;
  }
  return null;
}

// Like placeNearby, but makes room when blocked: breaks a block next to the bot,
// then walks a few blocks away and tries again.
export async function placeWithRoom(bot, item) {
  let placed = await placeNearby(bot, item);
  if (placed) return placed;
  const feet = bot.entity.position.floored();
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    const side = bot.blockAt(feet.offset(dx, 0, dz));
    const below = bot.blockAt(feet.offset(dx, -1, dz));
    if (!side || side.boundingBox !== "block" || !side.diggable || below?.boundingBox !== "block") continue;
    await digBlock(bot, side);
    placed = await placeNearby(bot, item);
    if (placed) return placed;
    break;
  }
  for (const [dx, dz] of [
    [4, 0],
    [-4, 0],
    [0, 4],
    [0, -4],
  ]) {
    try {
      await travel(bot, new goals.GoalNear(feet.x + dx, feet.y, feet.z + dz, 1), "a free spot", 10000);
    } catch {
      continue;
    }
    placed = await placeNearby(bot, item);
    if (placed) return placed;
  }
  return null;
}

export function bestFood(bot) {
  const items = bot.inventory.items();
  for (const name of FOODS) {
    const food = items.find((i) => i.name === name);
    if (food) return food;
  }
  return null;
}

// Health only comes back from HEALS_FROM food up: a wounded bot eats before it is hungry.
const HUNGRY = 14;
export const HEALS_FROM = 18;
export const wantsToEat = (bot) => bot.food <= HUNGRY || (bot.health < 20 && bot.food < HEALS_FROM);

export async function eat(bot) {
  if (bot.game?.gameMode === "creative") return "I don't need to eat in creative mode.";
  if (bot.food >= 20) return "I'm not hungry.";
  const food = bestFood(bot);
  if (!food) throw new Error("I have nothing to eat.");
  const held = bot.heldItem;
  // One hand for both: no bite in the middle of a dig, no dig in the middle of a bite (digBlock).
  for (let i = 0; i < 100 && (bot.targetDigBlock || bot.placing); i++) await sleep(50);
  if (bot.placing) throw new Error("My hand is busy: I will eat in a moment.");
  const left = () => bot.inventory.items().reduce((n, i) => n + (i.name === food.name ? (i.count ?? 1) : 0), 0);
  const before = [left(), bot.food];
  bot.meal = bot.equip(food, "hand").then(() => bot.consume());
  let eaten;
  try {
    await bot.meal;
    // Only what is really gone was eaten: a hand that changes cancels the bite without a word.
    eaten = await waitFor(bot.inventory, "updateSlot", () => left() < before[0] || bot.food > before[1], 700);
  } finally {
    bot.meal = null;
    const back = held && held.name !== food.name && bot.inventory.items().find((i) => i.type === held.type);
    if (back) await bot.equip(back, "hand");
  }
  if (!eaten) throw new Error(`I could not finish my ${food.name}.`);
  return `Ate ${food.name}. Food ${bot.food}/20.`;
}

// An enderman leaves alone whoever leaves it alone: it only counts once it screams.
const ANGRY = 17;
export function hostilesNear(bot, radius = 16) {
  return Object.values(bot.entities ?? {})
    .filter((e) => (e.type === "hostile" || HOSTILE.has(e.name)) && !(e.name === "enderman" && !e.metadata?.[ANGRY]))
    .filter((e) => e.position && e.position.distanceTo(bot.entity.position) <= radius)
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
}

// What a blow does with each tool, at the pace the reflexes strike. Anything beats bare hands.
const DAMAGE = { sword: 4, axe: 4, pickaxe: 2, shovel: 2 };
const HARDER = { stone: 1, iron: 2, diamond: 3, netherite: 4 };
export function damageOf(name = "") {
  const [, material, kind] = name.match(/^(\w+)_(sword|axe|pickaxe|shovel)$/) ?? [];
  return kind ? DAMAGE[kind] + (HARDER[material] ?? 0) : 1;
}

export function bestWeapon(bot) {
  const arms = (bot.inventory?.items() ?? []).filter((i) => damageOf(i.name) > 1);
  return arms.sort((a, b) => damageOf(b.name) - damageOf(a.name) || b.name.endsWith("_sword") - a.name.endsWith("_sword"))[0];
}

export async function equipWeapon(bot) {
  const weapon = bestWeapon(bot);
  if (weapon) await bot.equip(weapon, "hand");
}

// Watches the strategies between two orders: one that applies is played now, not when the next card comes.
export function startWatch(bot, { agent, play, report = () => {} }) {
  const guard = setInterval(() => {
    if (bot.entity && agent.idle && strategyNow(bot))
      agent
        .takeTurn(play)
        .then(report)
        .catch((error) => report(error.message));
  }, 200);
  return () => clearInterval(guard);
}

const TELL_AGAIN_MS = 10000;
// The body's reflexes: strike what is in reach, eat when hungry. Everything else is decided in School Agent.
const BITE_AGAIN_MS = 3000;
export function startReflexes(bot, { getConfig, report = () => {} }) {
  let busy = false;
  let struck = 0;
  let biteAt = 0; // a bite that failed is not tried again at once
  const told = new Map(); // monster -> when it was last reported
  const timer = setInterval(async () => {
    if (busy || !bot.entity) return;
    busy = true;
    try {
      const config = getConfig();
      if (config.selfDefense) {
        const foe = hostilesNear(bot, 5).find((e) => reaches(bot, e));
        if (foe) {
          // One hand for both: a block being placed goes first, it is over in a moment.
          if (bot.placing || Date.now() - struck < recoverMs(bestWeapon(bot))) return;
          await equipWeapon(bot);
          await bot.lookAt(foe.position.offset(0, foe.height * 0.8, 0), true);
          if (bot.placing) return;
          struck = Date.now();
          bot.attack(foe);
          if (struck - (told.get(foe.id) ?? 0) > TELL_AGAIN_MS) report(`Defending myself against a ${foe.name}.`);
          told.set(foe.id, struck);
          return;
        }
      }
      if (config.autoEat && bot.game?.gameMode !== "creative" && Date.now() >= biteAt && wantsToEat(bot) && bestFood(bot)) {
        biteAt = Date.now() + BITE_AGAIN_MS;
        report(await eat(bot));
        biteAt = 0;
      }
    } catch {
      // a reflex never stops the bot
    } finally {
      busy = false;
    }
  }, 100);
  bot.once("end", () => clearInterval(timer));
  return () => clearInterval(timer);
}

// Every sensor a rule can name.
export const SENSORS = Object.keys(sensors({}));
