// Smelting, by the rules of the game: a furnace, fuel, ten seconds per item.
import { isA } from "./families.js";
import { alarm, craft, digBlock, collectDrops, placeWithRoom, serverReady, sleep, travel } from "./survival.js";
import pathfinderPkg from "mineflayer-pathfinder";

const { goals } = pathfinderPkg;

// What comes out of the furnace, and what goes in.
const SMELTS = {
  iron_ingot: ["raw_iron"],
  gold_ingot: ["raw_gold"],
  copper_ingot: ["raw_copper"],
  cooked_meat: ["beef", "porkchop", "mutton", "chicken", "rabbit"],
};
export const SMELTED = Object.keys(SMELTS);
const FUELS = [
  ["coal", 8],
  ["charcoal", 8],
  ["planks", 1.5],
  ["log", 1.5],
];
const NEAR = 32;
const HOME_RANGE = 96; // the furnace at home is worth the walk
const ITEM_MS = 10000;

// Fuel for `count` items: the first kind the bot has enough of. Null when none is enough.
export function fuelFor(items, count) {
  for (const [name, each] of FUELS) {
    const needed = Math.ceil(count / each);
    const item = items.find((i) => isA(i.name, name) && i.count >= needed);
    if (item) return { item, needed };
  }
  return null;
}

// Fuel, and a furnace: its own, the one in its house, or the stone to make one.
export function canSmelt(bot) {
  const items = bot.inventory?.items?.() ?? [];
  const count = (name) => items.reduce((n, i) => n + (i.name === name ? i.count : 0), 0);
  const furnace = count("furnace") > 0 || count("cobblestone") >= 8 || Boolean(bot.hasHomeFurnace?.());
  return furnace && Boolean(fuelFor(items, 1));
}

export async function smelt(bot, wanted, count, { home, shouldStop = () => false }) {
  const from = SMELTS[wanted];
  if (!from) throw new Error(`I can smelt these: ${SMELTED.join(", ")}.`);
  const carried = () => bot.inventory.items();
  const raw = carried().find((i) => from.includes(i.name));
  if (!raw) throw new Error(`I have no ${from.join(" or ")} to smelt.`);
  const times = Math.min(count, raw.count);
  if (!fuelFor(carried(), times)) throw new Error("I have no fuel: I need coal, planks or logs.");

  const { block, mine } = await furnaceNear(bot, home);
  const fuel = fuelFor(carried(), times); // looked up again: a furnace may have been made on the way
  if (!fuel) throw new Error("I have no fuel left: I need coal, planks or logs.");
  let got = 0;
  let stopped = null;
  bot.crafting = true; // this window is ours: closeStrayWindows leaves it open
  try {
    const furnace = await bot.openFurnace(block);
    await furnace.putFuel(fuel.item.type, null, fuel.needed);
    await furnace.putInput(raw.type, null, times);
    const end = Date.now() + times * ITEM_MS + 5000;
    while (Date.now() < end && (furnace.outputItem()?.count ?? 0) < times && !shouldStop() && !(stopped = alarm(bot))) await sleep(250);
    // What is not done comes back in the bag, whatever the reason for leaving.
    got = furnace.outputItem()?.count ?? 0;
    if (got) await furnace.takeOutput();
    if (furnace.inputItem()) await furnace.takeInput();
    if (furnace.fuelItem()) await furnace.takeFuel();
    furnace.close();
  } finally {
    bot.crafting = false;
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    await serverReady(bot);
  }
  if (mine && !stopped) {
    await digBlock(bot, block);
    await collectDrops(bot, block.position);
  }
  if (!got) throw new Error(stopped ? `I left the furnace: ${stopped}.` : `the furnace did not smelt the ${raw.name}`);
  return `Smelted ${got} ${raw.name} into ${wanted === "cooked_meat" ? `cooked_${raw.name}` : wanted}${stopped ? `, then left: ${stopped}` : ""}.`;
}

// A furnace close by, or the one at home, or its own: put down for the job and taken back after.
async function furnaceNear(bot, home) {
  const look = () => bot.findBlock({ matching: bot.registry.blocksByName.furnace.id, maxDistance: NEAR });
  let block = look();
  const base = home?.get();
  if (!block && base?.decor?.furnace && Math.hypot(bot.entity.position.x - base.origin.x, bot.entity.position.z - base.origin.z) < HOME_RANGE) {
    await travel(bot, new goals.GoalNear(base.origin.x + Math.floor(base.built.width / 2), base.origin.y, base.origin.z + 1, 1), "my furnace", 60000);
    block = look();
  }
  if (block) {
    await travel(bot, new goals.GoalNear(block.position.x, block.position.y, block.position.z, 2), "the furnace");
    return { block, mine: false };
  }
  const own = () => bot.inventory.items().find((i) => i.name === "furnace");
  if (!own()) await craft(bot, "furnace", 1);
  block = await placeWithRoom(bot, own());
  if (!block) throw new Error("There is no free spot next to me for the furnace.");
  return { block, mine: true };
}
