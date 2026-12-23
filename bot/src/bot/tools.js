// The actions the model can call, described in the OpenAI function-calling format
// that Nebius Token Factory accepts, and their Mineflayer implementations.
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { HOME_LIMITS, PLAN_FORMAT, buildOrder, homePlan, parsePlan } from "./plans.js";
import { chatLine } from "./chat.js";
import { isA, variants } from "./families.js";
import { GoalBreak, fromTheGround, isTree, withTowers } from "./moves.js";
import { DECOR, countDecor, decorSpots, inHomeShell } from "./home.js";
import { seek } from "./seek.js";
import {
  canLeanOn,
  collectDrops,
  craft,
  digBlock,
  eat,
  equipFor,
  gainedSince,
  hostilesNear,
  inventoryCounts,
  placeWithRoom,
  sensors,
  alarm,
  Alarmed,
  travel,
  untilNight,
  waitFor,
} from "./survival.js";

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
    "Find the nearest blocks of a type (for example log, stone, dirt; log means any wood, oak_log only oak), break them with the best tool and pick up what drops.",
    { block: { type: "string" }, count: { type: "integer", minimum: 1, maximum: 16 } },
    ["block"],
  ),
  fn("place_block", "Place a block from the inventory next to the bot.", { block: { type: "string" } }, ["block"]),
  fn(
    "craft_item",
    "Craft an item (for example planks, stick, crafting_table, wooden_pickaxe; planks means any wood). Uses, places or makes a crafting table when needed and says which ingredients are missing.",
    { item: { type: "string" }, count: { type: "integer", minimum: 1, maximum: 64 } },
    ["item"],
  ),
  fn("eat", "Eat the best food in the inventory."),
  fn(
    "take_shelter",
    "Hide until it is safe (day, no monster near): in the bot's house if it is finished and near, door closed; otherwise in an emergency shelter of blocks built around the bot, taken back afterwards.",
  ),
  fn(
    "build_home",
    "Build or grow the bot's own house, always at the same place: walls around a width x depth floor, a door, a flat roof. Places what the materials allow; call again later to finish or to make it bigger.",
    {
      width: { type: "integer", minimum: HOME_LIMITS.width[0], maximum: HOME_LIMITS.width[1] },
      depth: { type: "integer", minimum: HOME_LIMITS.depth[0], maximum: HOME_LIMITS.depth[1] },
      height: { type: "integer", minimum: HOME_LIMITS.height[0], maximum: HOME_LIMITS.height[1], description: "Wall height." },
      material: { type: "string", description: "Block, e.g. planks (any wood), oak_planks or cobblestone." },
    },
    ["width", "depth"],
  ),
  fn(
    "decorate_home",
    "Furnish the bot's finished house: makes the item if it does not carry one and places it along an inner wall, until the house has `count` of them.",
    { item: { type: "string", enum: DECOR }, count: { type: "integer", minimum: 1, maximum: 12 } },
    ["item"],
  ),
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
// options.home: a HomeStore, where the house stands (build_home).
export function makeExecutors(bot, { onProgress = () => {}, shouldStop = () => false, home = null } = {}) {
  const player = (name) => {
    const entity = bot.players[name]?.entity;
    if (!entity) throw new Error(`I can't see ${name}.`);
    return entity;
  };
  const blockIds = (name) => {
    const names = variants(bot.registry.blocksByName, name);
    if (!names.length) throw new Error(`Unknown block "${name}".`);
    return names.map((n) => bot.registry.blocksByName[n].id);
  };
  const placeable = (name) => variants(bot.registry.blocksByName, name).some((n) => bot.registry.itemsByName[n]);

  const countItem = (name) =>
    bot.inventory
      .items()
      .filter((i) => isA(i.name, name))
      .reduce((n, i) => n + i.count, 0);

  // Places `blocks` from `origin`: bottom layer first, far side first. Cells in `clear` are dug out
  // first. With `partial`, runs out of materials quietly and reports how many are missing.
  const buildAt = (...args) => withTowers(bot, () => placeAll(...args));
  async function placeAll(origin, blocks, { clear = [], partial = false, max = Infinity, reserve = 0 } = {}) {
    const creative = bot.game?.gameMode === "creative";
    let placed = 0;
    let missing = 0;
    const skipped = [];
    for (const c of clear) {
      if (shouldStop()) return { placed, total: blocks.length, skipped, missing, stopped: true };
      const here = bot.blockAt(origin.offset(c.x, c.y, c.z));
      if (here && here.boundingBox !== "empty" && here.diggable && !here.name.endsWith("_door") && !DECOR.includes(here.name))
        await digBlock(bot, here).catch(() => skipped.push(`air at layer ${c.y + 1}`));
    }
    const order = buildOrder(blocks);
    for (const [i, b] of order.entries()) {
      if (shouldStop()) return { placed, total: order.length, skipped, missing, stopped: true };
      const reason = alarm(bot);
      if (reason) return { placed, total: order.length, skipped, missing, stopped: true, reason };
      const pos = origin.offset(b.x, b.y, b.z);
      onProgress({ done: i, total: order.length, block: b.block });
      const here = bot.blockAt(pos);
      if (isA(here?.name, b.block) || (partial && here?.name === STRONG)) continue;
      if (partial && !creative && countItem(b.block) <= reserve) {
        missing++;
        continue;
      }
      try {
        if (here && here.name !== "air" && here.boundingBox !== "empty") {
          if (bot.entity.position.distanceTo(pos) > 4) await travel(bot, new goals.GoalNear(pos.x, pos.y, pos.z, 3), "the build spot", 15000);
          await digBlock(bot, here);
        }
        await placeAt(bot, pos, b.block, creative);
        if (++placed >= max) break;
      } catch {
        skipped.push(`${b.block} at layer ${b.y + 1}`);
      }
    }
    onProgress({ done: order.length, total: order.length });
    return { placed, total: order.length, skipped, missing, done: !missing && !skipped.length };
  }

  async function closeDoor(at) {
    const door = bot.blockAt(at);
    if (door?.name.endsWith("_door") && door.getProperties?.().open) await bot.activateBlock(door);
  }

  // Emergency shelter: blocks around the cells the bot stands in (feet and head) and one roof.
  // Returns where it placed them, to take them back once it is safe.
  async function wallIn() {
    const creative = bot.game?.gameMode === "creative";
    const feet = bot.entity.position;
    const base = feet.floored();
    const mine = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (occupies(feet, base.offset(dx, 0, dz))) mine.push(base.offset(dx, 0, dz));
    const key = (p) => `${p.x},${p.z}`;
    const taken = new Set(mine.map(key));
    const spots = [];
    for (const cell of mine) {
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const side = cell.offset(dx, 0, dz);
        if (!taken.has(key(side)) && !spots.some((s) => s.equals(side))) spots.push(side, side.offset(0, 1, 0));
      }
      spots.push(cell.offset(0, 2, 0));
    }
    const placed = [];
    for (const pos of spots) {
      if (bot.blockAt(pos)?.boundingBox === "block") continue;
      const block = SHELTER_BLOCKS.find((b) => countItem(b));
      if (!block && !creative) break;
      try {
        await placeAt(bot, pos, block ?? "dirt", creative);
        placed.push(pos);
      } catch {
        // nothing to lean on there: the next spots still help
      }
    }
    return placed;
  }

  // A wooden door in the doorway: crafted if needed, placed from outside so that it opens inwards.
  // Returns nothing when the door is there.
  async function placeDoor(at) {
    if (isA(bot.blockAt(at)?.name, "door")) return;
    if (!countItem("door")) await craft(bot, "door", 1);
    await travel(bot, new goals.GoalNear(at.x + 0.5, at.y, at.z - 2, 1), "the front of my house", 15000);
    await bot.equip(
      bot.inventory.items().find((i) => isA(i.name, "door")),
      "hand",
    );
    await bot.lookAt(at.offset(0.5, 0.5, 0.5), true);
    await bot.placeBlock(bot.blockAt(at.offset(0, -1, 0)), new Vec3(0, 1, 0));
    if (!isA(bot.blockAt(at)?.name, "door")) throw new Error("the server did not keep the door");
  }

  const tools = {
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
      const ids = blockIds(block);
      const before = inventoryCounts(bot);
      let done = 0;
      let reason = "";
      const skipped = new Set(); // blocks the bot could not get or break: try the next one, three at most
      let alarmed = null;
      while (done < Math.min(count, 16) && skipped.size < 3 && !shouldStop()) {
        if ((alarmed = alarm(bot))) break;
        const spot = reachableFirst(bot, bot.findBlocks({ matching: ids, maxDistance: RADIUS, count: 256 })).find(
          (p) => !skipped.has(p.toString()) && fromTheGround(bot, p) && !inHomeShell(bot.home?.(), p),
        );
        if (!spot) {
          // None left around: go and look further, unless some are there but out of reach.
          if (!skipped.size && (await seek(bot, ids, block, shouldStop))) continue;
          break;
        }
        const target = bot.blockAt(spot);
        const problem = await equipFor(bot, target);
        if (problem) return done ? `Broke ${done} ${block}, then: ${problem}` : problem;
        try {
          await travel(bot, new GoalBreak(target.position, bot.world), `the ${block} at ${spot}`, 20000);
          const gone = waitFor(bot, `blockUpdate:${target.position}`, (_old, now) => now?.type !== target.type, 4000);
          await digBlock(bot, target);
          // pong: the server confirms the block is gone
          if (!(await gone)) throw new Error(`the server did not confirm the ${block} at ${spot} broke`);
        } catch (error) {
          if (error instanceof Alarmed) {
            alarmed = alarm(bot) ?? error.message;
            break;
          }
          skipped.add(spot.toString());
          reason = error.message;
          continue;
        }
        done++;
        await collectDrops(bot, target.position);
      }
      if (alarmed) {
        const got = gainedSince(bot, before);
        return `Interrupted after ${done} ${block}${got ? ` (picked up ${got})` : ""}: ${alarmed}.`;
      }
      if (!done)
        throw new Error(
          skipped.size ? `I could not get any ${block} (${reason}).` : `I looked for ${block} and found none yet: I will carry on from here next time.`,
        );
      const gained = gainedSince(bot, before);
      return gained ? `Broke ${done} ${block} and picked up ${gained}.` : `Broke ${done} ${block} but picked nothing up.`;
    },

    async place_block({ block }) {
      const item = bot.inventory.items().find((i) => isA(i.name, block));
      if (!item) throw new Error(`I have no ${block}.`);
      const placed = await placeWithRoom(bot, item);
      if (!placed) throw new Error("There is no free spot next to me.");
      return `Placed ${item.name}.`;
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
      const unknown = Object.keys(parsed.materials).filter((b) => !placeable(b));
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
      const { placed, total, skipped, stopped, reason } = await buildAt(origin, parsed.blocks);
      const size = `${parsed.size.x}x${parsed.size.z}, ${parsed.size.y} high`;
      if (stopped) return `Stopped after placing ${placed} of ${total} blocks${reason ? `: ${reason}` : ""}.`;
      return skipped.length
        ? `Built ${placed} of ${total} blocks (${size}). Could not place ${skipped.length}: ${skipped.slice(0, 5).join("; ")}.`
        : `Built the plan: ${placed} blocks placed (${size}).`;
    },

    // The shelter grows with the game: an emergency hut of blocks around the bot at first, the house
    // once it is finished. Waits there until it is safe again, nine minutes at most (a night lasts ~8).
    async take_shelter() {
      const started = Date.now();
      const saved = home?.get();
      const origin = saved?.origin && new Vec3(saved.origin.x, saved.origin.y, saved.origin.z);
      let where;
      let walls = [];
      if (saved?.built && origin.distanceTo(bot.entity.position) < 64) {
        const { width, depth } = saved.built;
        const inside = origin.offset(Math.floor(width / 2), 0, Math.floor(depth / 2));
        await travel(bot, new goals.GoalBlock(inside.x, inside.y, inside.z), "the inside of my house", 60000, { watch: false });
        await closeDoor(origin.offset(Math.floor(width / 2), 0, 0));
        where = "in my house";
      } else {
        walls = await wallIn();
        where = `in an emergency shelter (${walls.length} blocks)`;
      }
      while (sensors(bot).danger && Date.now() - started < SHELTER_MAX_MS && !shouldStop()) await new Promise((r) => setTimeout(r, 2000));
      const minutes = Math.round((Date.now() - started) / 60000);
      const safe = !sensors(bot).danger;
      for (const pos of walls) {
        const b = bot.blockAt(pos);
        if (b && b.boundingBox === "block") await digBlock(bot, b).catch(() => {});
      }
      return `Sheltered ${where} for ${minutes} min; ${safe ? "it is safe again" : "still dangerous, I stopped waiting"}.`;
    },

    // The bot's own house, always at the same place: each call places what the materials allow
    // and the next call carries on, so the house grows as the bot gathers.
    async build_home({ width = 5, depth = 5, height = 2, material = "planks" }) {
      material = String(material)
        .toLowerCase()
        .replace(/^minecraft:/, "");
      if (!placeable(material)) throw new Error(`I don't know the block ${material}.`);
      const plan = homePlan({ width, depth, height, material });
      const size = `${plan.size.x}x${plan.size.z}, walls ${plan.size.y - 1} high`;
      const saved = home?.get();
      let origin = saved?.origin ? new Vec3(saved.origin.x, saved.origin.y, saved.origin.z) : frontOrigin(bot);
      // Anchored once, on the ground rather than at the bot's feet (it may stand on a bump). Never again:
      // the house's own foundation would then count as missing ground and sink it one block per pass.
      if (!saved?.grounded) {
        origin = new Vec3(origin.x, groundLevel(bot, origin, plan.size, material), origin.z);
        home?.set({ origin: { x: origin.x, y: origin.y, z: origin.z }, grounded: true, built: saved?.built ?? null });
      }
      const blocks = [...foundation(bot, origin, plan.size, material), ...plan.blocks];
      const { placed, total, skipped, missing, stopped, done, reason } = await buildAt(origin, blocks, { clear: plan.clear, partial: true });
      // The door comes last: walls and roof first, then 6 planks for the door.
      let doorProblem = null;
      if (done) doorProblem = await placeDoor(origin.offset(plan.door.x, plan.door.y, plan.door.z)).catch((e) => e.message);
      if (done && !doorProblem) {
        home?.set({ ...home.get(), built: { width: plan.size.x, depth: plan.size.z, height: plan.size.y - 1, material } });
        return `My house is ${size} at ${origin}, door included.${placed ? ` I placed ${placed} blocks.` : ""}`;
      }
      if (done) return `House ${size}: walls and roof done; the door is missing (${doorProblem}).`;
      if (stopped) return `Stopped after placing ${placed} blocks of my house${reason ? `: ${reason}` : ""}.`;
      const left = [missing && `${missing} more ${material}`, skipped.length && `${skipped.length} blocks I could not place`].filter(Boolean).join(" and ");
      // Waiting for blocks is not a failure: the next pass carries on once the bot has gathered more.
      if (!placed && missing) return `House ${size}: waiting for ${material}, ${missing} still to place.`;
      return `House ${size}: ${total - missing - skipped.length} of ${total} blocks in place (${placed} just now); still needs ${left}.`;
    },

    async decorate_home({ item, count = 1 }) {
      if (!DECOR.includes(item)) throw new Error(`I can put these in my house: ${DECOR.join(", ")}.`);
      const saved = home?.get();
      if (!saved?.built) return "My house is not finished yet: the decoration comes after.";
      const nameAt = (p) => bot.blockAt(new Vec3(p.x, p.y, p.z))?.name;
      const door = saved.origin.x + Math.floor(saved.built.width / 2);
      const enter = (z) => travel(bot, new goals.GoalBlock(door, saved.origin.y, z), "the inside of my house", 60000);
      let placed = 0;
      for (;;) {
        // Craft first: a table or stone may be needed outside.
        if (nameAt(decorSpots(saved)[0]) !== undefined && countDecor(saved, nameAt)[item] >= count) break;
        if (!countItem(item)) await craft(bot, item, 1);
        await enter(saved.origin.z + 1);
        if (countDecor(saved, nameAt)[item] >= count) break;
        const spot = decorSpots(saved).find((p) => nameAt(p) === "air");
        if (!spot) throw new Error("There is no room left in my house.");
        await enter(spot.z);
        // pong: what was just crafted can take a moment to show up in the inventory
        const carried = () => bot.inventory.items().find((i) => i.name === item);
        if (!(await waitFor(bot.inventory, "updateSlot", carried, 5000))) throw new Error(`I no longer carry a ${item}.`);
        await bot.equip(carried(), "hand");
        await bot.placeBlock(bot.blockAt(new Vec3(spot.x, spot.y - 1, spot.z)), new Vec3(0, 1, 0));
        if (nameAt(spot) !== item) throw new Error(`the server did not keep the ${item}`);
        placed++;
        home.set({ ...home.get(), decor: countDecor(saved, nameAt) });
      }
      return placed ? `Placed ${placed} ${item} in my house.` : `My house already has ${count} ${item}.`;
    },

    // Upkeep of the finished house, a little at a time: what is missing is repaired and the planks give
    // way to stone, walls first. Fetches the stone it needs. Returns null when there is nothing to do.
    async reinforce_home() {
      const { origin: o, built } = home?.get() ?? {};
      if (!built) return null;
      const origin = new Vec3(o.x, o.y, o.z);
      const { blocks } = homePlan({ ...built, material: STRONG });
      const weak = () => blocks.filter((b) => bot.blockAt(origin.offset(b.x, b.y, b.z))?.name !== STRONG).length;
      const before = weak();
      if (!before) return null;
      if (countItem(STRONG) <= STONE_RESERVE) return digForStone({ block: "stone", count: 8 });
      await buildAt(origin, blocks, { partial: true, max: 8, reserve: STONE_RESERVE });
      const left = weak();
      if (left >= before) throw new Error("I could not reinforce my house this time.");
      return `House reinforced: ${blocks.length - left} of ${blocks.length} blocks are stone.`;
    },

    say({ message }) {
      bot.chat(chatLine(message));
      return "Said it.";
    },
  };

  const digForStone = tools.dig_block;
  for (const name of ["dig_block", "build_home", "build_plan", "decorate_home", "reinforce_home"]) {
    const work = tools[name];
    tools[name] = (args) =>
      untilNight(
        bot,
        () => work(args),
        () => (shouldStop() ? "Night has fallen." : tools.take_shelter()),
      );
  }
  return tools;
}

// Blocks at arm's height first: the nearest log is often the top of a tree whose trunk is gone,
// out of reach without a ladder. Climbing costs more than walking, so height counts double.
export function reachableFirst(bot, spots) {
  const feet = bot.entity.position;
  const cost = (p) => p.distanceTo(feet) + 2 * Math.max(0, p.y - feet.y - 2);
  return [...spots].sort((a, b) => cost(a) - cost(b));
}

// Ground under a footprint: the most common height of the natural surface (the house material,
// leaves and logs do not count, so an unfinished house or a tree does not lift the floor).
const NOT_GROUND = new Set(["air", "cave_air", "water", "lava", "short_grass", "tall_grass", "snow"]);
export function groundLevel(bot, origin, size, material) {
  const heights = new Map();
  for (let z = 0; z < size.z; z++) {
    for (let x = 0; x < size.x; x++) {
      for (let y = origin.y + 4; y >= origin.y - 6; y--) {
        const b = bot.blockAt(new Vec3(origin.x + x, y, origin.z + z));
        if (b && !isA(b.name, material) && !isTree(b.name) && !NOT_GROUND.has(b.name) && b.boundingBox === "block") {
          heights.set(y, (heights.get(y) ?? 0) + 1);
          break;
        }
      }
    }
  }
  const [top] = [...heights.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] ?? [origin.y - 1];
  return top + 1;
}

// Holes in the ground under the house (air, water, a dip) are filled so that it does not float.
export function foundation(bot, origin, size, material) {
  const holes = [];
  for (let z = 0; z < size.z; z++) {
    for (let x = 0; x < size.x; x++) {
      const b = bot.blockAt(origin.offset(x, -1, z));
      if (b && b.boundingBox !== "block") holes.push({ x, y: -1, z, block: material });
    }
  }
  return holes;
}

// Two blocks in front of the bot, at its feet level, snapped to the grid.
function frontOrigin(bot) {
  const yaw = bot.entity.yaw;
  const dx = Math.round(-Math.sin(yaw));
  const dz = Math.round(-Math.cos(yaw));
  return bot.entity.position.floored().offset(dx * 2, 0, dz * 2);
}

// What the finished house is reinforced with, and how much of it stays for the tools.
const STRONG = "cobblestone";
const STONE_RESERVE = 8;
const SHELTER_MAX_MS = 9 * 60 * 1000;
const SHELTER_BLOCKS = ["dirt", "cobblestone", "planks"];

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
  const carried = () => bot.inventory.items().find((i) => isA(i.name, name));
  let item = carried();
  if (!item && creative) {
    const Item = (await import("prismarine-item")).default(bot.registry);
    await bot.creative.setInventorySlot(36, new Item(bot.registry.itemsByName[variants(bot.registry.itemsByName, name)[0]].id, 64));
    item = carried();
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
    if (canLeanOn(neighbour)) {
      await bot.placeBlock(neighbour, { x: -dx, y: -dy, z: -dz });
      return;
    }
  }
  throw new Error("nothing to lean on");
}
