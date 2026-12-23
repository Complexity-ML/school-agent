// The actions the model can call, described in the OpenAI function-calling format
// that Nebius Token Factory accepts, and their Mineflayer implementations.
import pathfinderPkg from "mineflayer-pathfinder";
import { PLAN_FORMAT, buildOrder, parsePlan } from "./plans.js";
import { chatLine } from "./chat.js";
import { collectDrops, craft, digBlock, eat, equipFor, gainedSince, hostilesNear, inventoryCounts, placeWithRoom, travel, waitFor } from "./survival.js";

const { goals } = pathfinderPkg;

const fn = (name, description, properties = {}, required = []) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

export const TOOL_DEFINITIONS = [
  fn("look_around", "Describe the bot's position, nearby players and the most common nearby blocks."),
  fn("inventory", "List the items the bot is carrying."),
  fn("come_to_player", "Walk to a player.", { player: { type: "string" } }, ["player"]),
  fn("follow_player", "Keep following a player until told to stop.", { player: { type: "string" } }, ["player"]),
  fn("go_to", "Walk to block coordinates.", { x: { type: "integer" }, y: { type: "integer" }, z: { type: "integer" } }, ["x", "y", "z"]),
  fn("stop", "Stop moving and following."),
  fn(
    "dig_block",
    "Find the nearest blocks of a type (for example oak_log, stone, dirt), break them with the best tool and pick up what drops.",
    { block: { type: "string" }, count: { type: "integer", minimum: 1, maximum: 16 } },
    ["block"],
  ),
  fn("place_block", "Place a block from the inventory next to the bot.", { block: { type: "string" } }, ["block"]),
  fn(
    "craft_item",
    "Craft an item (for example oak_planks, stick, crafting_table, wooden_pickaxe). Uses or places a crafting table when needed and says which ingredients are missing.",
    { item: { type: "string" }, count: { type: "integer", minimum: 1, maximum: 64 } },
    ["item"],
  ),
  fn("eat", "Eat the best food in the inventory."),
  fn(
    "build_plan",
    `Build a structure from a plan written in text layers, starting 2 blocks in front of the bot. Layer 1 is the ground; each line goes one block further, each character one block to the right; "." is air. Example:\n${PLAN_FORMAT}`,
    { plan: { type: "string", description: "The plan, in the text layer format." } },
    ["plan"],
  ),
  fn("say", "Say something in the chat.", { message: { type: "string" } }, ["message"]),
];

// Only offered in autonomous mode: the model calls it to end the chain.
export const FINISH_TOOL = fn(
  "finish",
  "End the autonomous run: the goal is reached or cannot be reached.",
  { summary: { type: "string", description: "One or two sentences on what was done." } },
  ["summary"],
);

const RADIUS = 32;

// options.onProgress({ done, total, block }) reports building progress;
// options.shouldStop() is checked between blocks.
export function makeExecutors(bot, { onProgress = () => {}, shouldStop = () => false } = {}) {
  const player = (name) => {
    const entity = bot.players[name]?.entity;
    if (!entity) throw new Error(`I can't see ${name}.`);
    return entity;
  };
  const blockId = (name) => {
    const block = bot.registry.blocksByName[name];
    if (!block) throw new Error(`Unknown block "${name}".`);
    return block.id;
  };

  const countItem = (name) =>
    bot.inventory
      .items()
      .filter((i) => i.name === name)
      .reduce((n, i) => n + i.count, 0);

  return {
    look_around() {
      const p = bot.entity.position.floored();
      const players = Object.values(bot.players)
        .filter((pl) => pl.entity && pl.username !== bot.username)
        .map((pl) => `${pl.username} (${Math.round(pl.entity.position.distanceTo(bot.entity.position))} m)`);
      const counts = {};
      for (const pos of bot.findBlocks({ matching: (b) => b.name !== "air", maxDistance: 8, count: 400 })) {
        const name = bot.blockAt(pos)?.name;
        if (name) counts[name] = (counts[name] ?? 0) + 1;
      }
      const blocks = Object.entries(counts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([n, c]) => `${n} x${c}`);
      const time = bot.time?.timeOfDay ?? 0;
      const daytime = time < 12000 ? "day" : time < 13000 ? "sunset" : time < 23000 ? "night" : "sunrise";
      const monsters = hostilesNear(bot, 16)
        .slice(0, 5)
        .map((e) => `${e.name} (${Math.round(e.position.distanceTo(bot.entity.position))} m)`);
      const vitals = bot.game?.gameMode === "creative" ? "Creative mode" : `Health ${Math.round(bot.health)}/20, food ${bot.food}/20`;
      return `Position ${p.x} ${p.y} ${p.z}. ${vitals}. It is ${daytime}. Players: ${players.join(", ") || "none"}. Monsters: ${monsters.join(", ") || "none"}. Blocks nearby: ${blocks.join(", ")}.`;
    },

    inventory() {
      const items = bot.inventory.items().map((i) => `${i.name} x${i.count}`);
      return items.length ? items.join(", ") : "The inventory is empty.";
    },

    async come_to_player({ player: name }) {
      const p = player(name).position;
      await travel(bot, new goals.GoalNear(p.x, p.y, p.z, 2), name, 60000);
      return `Arrived next to ${name}.`;
    },

    follow_player({ player: name }) {
      bot.pathfinder.setGoal(new goals.GoalFollow(player(name), 2), true);
      return `Following ${name}.`;
    },

    async go_to({ x, y, z }) {
      await travel(bot, new goals.GoalBlock(x, y, z), `${x} ${y} ${z}`, 60000);
      return `Arrived at ${x} ${y} ${z}.`;
    },

    stop() {
      bot.pathfinder.setGoal(null);
      return "Stopped.";
    },

    async dig_block({ block, count = 1 }) {
      const id = blockId(block);
      const before = inventoryCounts(bot);
      let done = 0;
      let reason = "";
      const skipped = new Set(); // blocks the bot could not get or break: try the next one, three at most
      while (done < Math.min(count, 16) && skipped.size < 3 && !shouldStop()) {
        const spot = reachableFirst(bot, bot.findBlocks({ matching: id, maxDistance: RADIUS, count: 64 })).find((p) => !skipped.has(p.toString()));
        if (!spot) break;
        const target = bot.blockAt(spot);
        const problem = await equipFor(bot, target);
        if (problem) return done ? `Broke ${done} ${block}, then: ${problem}` : problem;
        try {
          await travel(bot, new goals.GoalLookAtBlock(target.position, bot.world), `the ${block} at ${spot}`, 20000);
          const gone = waitFor(bot, `blockUpdate:${target.position}`, (_old, now) => now?.type !== target.type, 4000);
          await digBlock(bot, target);
          // pong: the server confirms the block is gone
          if (!(await gone)) throw new Error(`the server did not confirm the ${block} at ${spot} broke`);
        } catch (error) {
          skipped.add(spot.toString());
          reason = error.message;
          continue;
        }
        done++;
        await collectDrops(bot, target.position);
      }
      if (!done) throw new Error(skipped.size ? `I could not get any ${block} (${reason}).` : `No ${block} within ${RADIUS} blocks.`);
      const gained = gainedSince(bot, before);
      return gained ? `Broke ${done} ${block} and picked up ${gained}.` : `Broke ${done} ${block} but picked nothing up.`;
    },

    async place_block({ block }) {
      const item = bot.inventory.items().find((i) => i.name === block);
      if (!item) throw new Error(`I have no ${block}.`);
      const placed = await placeWithRoom(bot, item);
      if (!placed) throw new Error("There is no free spot next to me.");
      return `Placed ${block}.`;
    },

    craft_item({ item, count = 1 }) {
      return craft(
        bot,
        String(item)
          .toLowerCase()
          .replace(/^minecraft:/, ""),
        count,
      );
    },

    eat() {
      return eat(bot);
    },

    async build_plan({ plan }) {
      const parsed = parsePlan(plan);
      const unknown = Object.keys(parsed.materials).filter((b) => !bot.registry.blocksByName[b] || !bot.registry.itemsByName[b]);
      if (unknown.length) throw new Error(`I don't know these blocks: ${unknown.join(", ")}.`);
      const creative = bot.game?.gameMode === "creative";
      if (!creative) {
        const missing = Object.entries(parsed.materials)
          .map(([name, n]) => [name, n - countItem(name)])
          .filter(([, lack]) => lack > 0)
          .map(([name, lack]) => `${lack} ${name}`);
        if (missing.length) throw new Error(`To build this plan I'm missing: ${missing.join(", ")}.`);
      }
      const origin = frontOrigin(bot);
      const order = buildOrder(parsed.blocks);
      let placed = 0;
      const skipped = [];
      for (const [i, b] of order.entries()) {
        if (shouldStop()) return `Stopped after placing ${placed} of ${order.length} blocks.`;
        const pos = origin.offset(b.x, b.y, b.z);
        onProgress({ done: i, total: order.length, block: b.block });
        const here = bot.blockAt(pos);
        if (here?.name === b.block) continue;
        try {
          if (here && here.name !== "air" && here.boundingBox !== "empty") await digBlock(bot, here);
          await placeAt(bot, pos, b.block, creative);
          placed++;
        } catch {
          skipped.push(`${b.block} at layer ${b.y + 1}`);
        }
      }
      onProgress({ done: order.length, total: order.length });
      const size = `${parsed.size.x}x${parsed.size.z}, ${parsed.size.y} high`;
      return skipped.length
        ? `Built ${placed} of ${order.length} blocks (${size}). Could not place ${skipped.length}: ${skipped.slice(0, 5).join("; ")}.`
        : `Built the plan: ${placed} blocks placed (${size}).`;
    },

    say({ message }) {
      bot.chat(chatLine(message));
      return "Said it.";
    },
  };
}

// Blocks at arm's height first: the nearest log is often the top of a tree whose trunk is gone,
// out of reach without a ladder. Climbing costs more than walking, so height counts double.
export function reachableFirst(bot, spots) {
  const feet = bot.entity.position;
  const cost = (p) => p.distanceTo(feet) + 2 * Math.max(0, p.y - feet.y - 2);
  return [...spots].sort((a, b) => cost(a) - cost(b));
}

// Two blocks in front of the bot, at its feet level, snapped to the grid.
function frontOrigin(bot) {
  const yaw = bot.entity.yaw;
  const dx = Math.round(-Math.sin(yaw));
  const dz = Math.round(-Math.cos(yaw));
  return bot.entity.position.floored().offset(dx * 2, 0, dz * 2);
}

const FACES = [
  [0, -1, 0],
  [0, 1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
];

// Places one block at an exact position, leaning on any solid neighbour.
// Does a player standing at `feet` (0.6 wide, 1.8 tall) overlap the block cell `cell`?
export function occupies(feet, cell) {
  const overlap = (a0, a1, b0) => a0 < b0 + 1 && a1 > b0;
  return overlap(feet.x - 0.3, feet.x + 0.3, cell.x) && overlap(feet.y, feet.y + 1.8, cell.y) && overlap(feet.z - 0.3, feet.z + 0.3, cell.z);
}

async function placeAt(bot, pos, name, creative) {
  let item = bot.inventory.items().find((i) => i.name === name);
  if (!item && creative) {
    const Item = (await import("prismarine-item")).default(bot.registry);
    await bot.creative.setInventorySlot(36, new Item(bot.registry.itemsByName[name].id, 64));
    item = bot.inventory.items().find((i) => i.name === name);
  }
  if (!item) throw new Error(`no ${name}`);
  if (occupies(bot.entity.position, pos)) {
    // The bot stands (even partly) in the cell: the server would refuse the block. Step out of the way.
    await travel(bot, new goals.GoalInvert(new goals.GoalNear(pos.x, pos.y, pos.z, 2)), "a spot out of the way", 10000);
  } else if (bot.entity.position.floored().distanceTo(pos) > 4) {
    await travel(bot, new goals.GoalNear(pos.x, pos.y, pos.z, 3), "the build spot", 15000);
  }
  await bot.equip(item, "hand");
  for (const [dx, dy, dz] of FACES) {
    const neighbour = bot.blockAt(pos.offset(dx, dy, dz));
    if (neighbour && neighbour.boundingBox === "block") {
      await bot.placeBlock(neighbour, { x: -dx, y: -dy, z: -dz });
      return;
    }
  }
  throw new Error("nothing to lean on");
}
