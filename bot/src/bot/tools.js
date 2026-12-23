// The actions the model can call, described in the OpenAI function-calling format
// that Nebius Token Factory accepts, and their Mineflayer implementations.
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { HOME_LIMITS, PLAN_FORMAT, buildOrder, homePlan, parsePlan } from "./plans.js";
import { chatLine } from "./chat.js";
import { isA, variants } from "./families.js";
import { GoalBreak, fromTheGround, isTree, withTowers } from "./moves.js";
import { surface } from "./breath.js";
import { DECOR, countDecor, decorSpots, inHomeShell, onSite, sizeFor } from "./home.js";
import { climbs, reaches, tacticFor, towerHeight } from "./fight.js";
import { hunt } from "./hunt.js";
import { climbTo, explore, seek } from "./seek.js";
import { center, digDown, soundBelow } from "./shaft.js";
import { findKnown, isOre } from "./sight.js";
import { SMELTED, smelt } from "./smelt.js";
import {
  canGoOut,
  canLeanOn,
  collectDrops,
  craft,
  digBlock,
  eat,
  equipFor,
  gainedSince,
  hostilesNear,
  inventoryCounts,
  lacksTool,
  placeWithRoom,
  DANGER_DISTANCE,
  outmatched,
  refuge,
  sensors,
  sleep,
  tooFarTonight,
  alarm,
  bestFood,
  Alarmed,
  travel,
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
  fn(
    "smelt_item",
    "Smelt raw metal into ingots or cook meat, in the nearest furnace (it makes one if needed), with coal or wood it carries. About ten seconds each.",
    { item: { type: "string", enum: SMELTED }, count: { type: "integer", minimum: 1, maximum: 16 } },
    ["item"],
  ),
  fn("eat", "Eat the best food in the inventory."),
  fn(
    "take_shelter",
    "Hide until recovered when the monsters around are stronger than the bot: in its finished house if it is near, door closed, otherwise in an emergency shelter of blocks. Does nothing when the bot can hold its own.",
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
    "Furnish the bot's finished house: makes the item if it does not carry one and places it along an inner wall, until the house has `count` of them. When the house is full, it gathers what it takes and enlarges it first.",
    { item: { type: "string", enum: DECOR }, count: { type: "integer", minimum: 1, maximum: 12 } },
    ["item"],
  ),
  fn(
    "build_plan",
    `Build a structure from a plan written in text layers, starting 2 blocks in front of the bot. Layer 1 is the ground; each line goes one block further, each character one block to the right; "." is air. Example:\n${PLAN_FORMAT}`,
    { plan: { type: "string", description: "The plan, in the text layer format." } },
    ["plan"],
  ),
  fn("hunt", "Hunt animals for food: run after the nearest one, kill it and pick up its meat, until `count` more meat is carried.", {
    count: { type: "integer", minimum: 1, maximum: 16 },
  }),
  fn("explore", "Walk to a place the bot has not been to yet, the nearest to its base first, and say what is there."),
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
const DEEP = 8; // further down than this, it digs a shaft: the path would take too long to work out
const MINE = 12; // deeper than this below where it started, the bot comes back up when it is done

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

  const logOf = (material) => (material.endsWith("planks") ? material.replace("planks", "log") : null);
  const stands = (pos, block) => {
    const name = bot.blockAt(pos)?.name;
    return isA(name, block) || name === STRONG;
  };

  // Walks within reach first: from too far the server refuses, and the block stays.
  async function digAt(block) {
    const { x, y, z } = block.position;
    if (bot.entity.position.distanceTo(block.position) > 4) await travel(bot, new goals.GoalNear(x, y, z, 3), "the build spot", 15000);
    await digBlock(bot, block);
  }

  // Places `blocks` from `origin`: bottom layer first, far side first. Cells in `clear` are dug out
  // first. With `partial`, runs out of materials quietly and reports how many are missing.
  const buildAt = (...args) => withTowers(bot, () => placeAll(...args));
  async function placeAll(origin, blocks, { clear = [], partial = false, max = Infinity, reserve = 0, keep = () => false } = {}) {
    const creative = bot.game?.gameMode === "creative";
    let placed = 0;
    let missing = 0;
    const skipped = [];
    for (const c of clear) {
      if (shouldStop()) return { placed, total: blocks.length, skipped, missing, stopped: true };
      const here = bot.blockAt(origin.offset(c.x, c.y, c.z));
      const furniture = DECOR.includes(here?.name);
      if (furniture && keep(here.position)) continue;
      if (here && (furniture || here.boundingBox !== "empty") && here.diggable && !here.name.endsWith("_door"))
        await digAt(here).catch((e) => skipped.push(`air at layer ${c.y + 1} (${e.message})`));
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
          await digAt(here);
        }
        await placeAt(bot, pos, b.block, creative);
        if (++placed >= max) break;
      } catch (error) {
        skipped.push(`${b.block} at layer ${b.y + 1} (${error.message})`);
      }
    }
    onProgress({ done: order.length, total: order.length });
    return { placed, total: order.length, skipped, missing, done: !missing && !skipped.length };
  }

  async function closeDoor(at) {
    const door = bot.blockAt(at);
    if (door?.name.endsWith("_door") && door.getProperties?.().open) await bot.activateBlock(door);
  }

  // Out of sight at a run: monsters are slower than a running bot. As far as it gets, no complaint.
  // Round the water: swimming is slow, and nothing can be dug or placed there.
  async function runFrom(foe) {
    const { movements } = bot.pathfinder;
    const usual = movements.liquidCost;
    movements.liquidCost = 40;
    try {
      await travel(bot, new goals.GoalInvert(new goals.GoalFollow(foe, SAFE_DISTANCE)), "somewhere safe", 10000, { watch: false });
    } catch {
      // as far as it got
    } finally {
      movements.liquidCost = usual;
    }
  }

  // Out of the water, on the nearest dry ground.
  async function goAshore() {
    const open = (p) => bot.blockAt(p)?.boundingBox === "empty" && !bot.blockAt(p).liquid;
    const [shore] = bot
      .findBlocks({ matching: (b) => b.boundingBox === "block", maxDistance: SHORE, count: 4000 })
      .map((p) => p.offset(0, 1, 0))
      .filter((p) => open(p) && open(p.offset(0, 1, 0)));
    if (shore) await travel(bot, new goals.GoalBlock(shore.x, shore.y, shore.z), "the shore", 10000, { watch: false }).catch(() => {});
  }

  // Emergency shelter: the cells around those the bot stands in (feet and head), and a roof when
  // a spider could climb in.
  function shelterCells() {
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
      if (hostilesNear(bot, DANGER_DISTANCE).some(climbs)) spots.push(cell.offset(0, 2, 0));
    }
    return spots;
  }

  // Closes what is still open around the bot: a side can be refused while a monster stands in it, or
  // be blown up later, and a blow can push the bot aside: this runs again for as long as it hides.
  // `placed` collects the blocks put there, to take them back afterwards. Returns how many stay open.
  async function closeGaps(placed) {
    const creative = bot.game?.gameMode === "creative";
    const open = () => shelterCells().filter((pos) => bot.blockAt(pos)?.boundingBox !== "block");
    for (const pos of open()) {
      const block = SHELTER_BLOCKS.find((b) => countItem(b));
      if (!block && !creative) break;
      try {
        await placeAt(bot, pos, block ?? "dirt", creative);
        placed.push(pos);
      } catch {
        // nothing to lean on there yet, or a monster in the way: the next pass tries again
      }
    }
    return open().length;
  }

  let runs = 0; // since it started hiding
  let burrow = null; // the ground above the hole it hides in
  const nextTactic = () =>
    tacticFor(
      hostilesNear(bot, DANGER_DISTANCE),
      SHELTER_BLOCKS.reduce((n, b) => n + countItem(b), 0),
    );

  // The blocks it built with, last one first.
  async function takeBack(placed) {
    for (const pos of placed.splice(0).reverse()) {
      const b = bot.blockAt(pos);
      if (b?.boundingBox === "block") await digBlock(bot, b).catch(() => {});
    }
    const top = burrow;
    burrow = null;
    if (top) await climbTo(bot, top.y).catch(() => {});
  }

  const onPillar = (placed) => placed.some((p) => p.equals(bot.entity.position.floored().offset(0, -1, 0)));

  // One moment of the fight away from home: builds what these monsters call for. True while they are near.
  async function holdOut(placed) {
    const foes = hostilesNear(bot, DANGER_DISTANCE);
    const up = onPillar(placed);
    if (up && foes.some((f) => reaches(bot, f))) return true; // on its pillar: the reflexes strike
    const tactic = nextTactic();
    if (tactic === "hut" && burrow) return foes.length > 0; // closed in: nothing gets there
    if (bot.entity.isInWater && (tactic === "hut" || tactic === "tower")) await goAshore();
    // Distance first: what is close would fall into the hole with it, or stand where a wall goes.
    if (tactic === "hut" && !placed.length && foes[0]?.position.distanceTo(bot.entity.position) < ROOM_TO_BUILD && runs++ < MAX_RUNS) {
      await runFrom(foes[0]);
      return true;
    }
    if (up && tactic === "hut") await takeBack(placed); // walls need the ground to lean on
    if (tactic === "hut" && (await digIn(placed))) return true;
    if (tactic === "run") await runFrom(foes[0]);
    else if (tactic === "tower" && !up) await climbPillar(placed);
    if (tactic === "hut" || (tactic === "tower" && !placed.length)) await closeGaps(placed);
    return foes.length > 0;
  }

  // Three blocks down and one overhead: closed much sooner than walls, one block instead of eight.
  // False when the ground is too hard or hollow: walls then.
  async function digIn(placed) {
    const top = bot.entity.position.floored();
    if (onSite(bot.site?.(), top)) return false; // never through its own floor
    const below = [1, 2, 3].map((d) => bot.blockAt(top.offset(0, -d, 0)));
    if (below.some((b) => b?.boundingBox !== "block" || !b.diggable) || !soundBelow((p) => bot.blockAt(p), top)) return false;
    await equipFor(bot, below[0]);
    if (below.reduce((ms, b) => ms + bot.digTime(b), 0) > DIG_IN_MS) return false;
    bot.placing = true; // both hands on the hole: a blow would only slow it down
    try {
      await center(bot, top);
      for (let d = 1; d <= 3; d++) {
        const feet = top.offset(0, 1 - d, 0);
        if (!soundBelow((p) => bot.blockAt(p), feet)) return false;
        // Too late to hide: what stands at the edge would come down too. Up again, sword in hand.
        if (hostilesNear(bot, EDGE).length) return false;
        await digBlock(bot, bot.blockAt(feet.offset(0, -1, 0)));
        for (let i = 0; i < 20 && bot.entity.position.y > feet.y - 0.9; i++) await sleep(50);
      }
      const lid = top.offset(0, -1, 0);
      await placeAt(
        bot,
        lid,
        SHELTER_BLOCKS.find((b) => countItem(b)),
        false,
      );
      placed.push(lid);
      burrow = top;
      return true;
    } catch {
      return false; // pushed aside: walls, or another try at the next pass
    } finally {
      bot.placing = false;
    }
  }

  // A pillar under its feet: from up there it hits the zombies and they cannot reach it.
  async function climbPillar(placed) {
    const base = bot.entity.position.floored();
    await center(bot, base);
    for (let left = towerHeight((p) => bot.blockAt(p), base); left > 0; left--) {
      const under = bot.entity.position.floored();
      const block = bot.inventory.items().find((i) => SHELTER_BLOCKS.some((b) => isA(i.name, b)));
      if (!block) break;
      bot.placing = true; // the hand is taken: no sword until the block is down
      try {
        const plant = bot.blockAt(under);
        if (plant?.name !== "air" && plant?.diggable) await digBlock(bot, plant); // grass in the way
        await bot.equip(block, "hand");
        await bot.look(bot.entity.yaw, -Math.PI / 2, true);
        bot.setControlState("jump", true);
        for (let i = 0; i < 30 && bot.entity.position.y < under.y + 1.05; i++) await sleep(20);
        await bot.placeBlock(bot.blockAt(under.offset(0, -1, 0)), new Vec3(0, 1, 0));
        placed.push(under);
      } catch (error) {
        // pushed aside by a blow: the next pass tries again
        bot.emit("pillarFailed", error);
        break;
      } finally {
        bot.setControlState("jump", false);
        bot.placing = false;
      }
      for (let i = 0; i < 20 && !bot.entity.onGround; i++) await sleep(50);
    }
  }

  // The floor cells still to lay. Not under furniture: a torch would fall.
  const floorToLay = (origin, floor) =>
    floor.filter(({ x, y, z, block }) => !stands(origin.offset(x, y, z), block) && !DECOR.includes(bot.blockAt(origin.offset(x, y + 1, z))?.name));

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
        if (isOre(name) && !bot.seenOres?.has(pos.toString())) continue; // buried: it cannot know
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
      const lacking = lacksTool(bot, bot.registry.blocks[ids[0]]);
      if (lacking) throw new Error(lacking);
      const before = inventoryCounts(bot);
      const ground = bot.entity.position.y;
      let done = 0;
      let reason = "";
      const skipped = new Set(); // blocks the bot could not get or break: try the next one, three at most
      let alarmed = null;
      while (done < Math.min(count, 16) && skipped.size < 3 && !shouldStop()) {
        if ((alarmed = alarm(bot))) break;
        const spot = reachableFirst(bot, findKnown(bot, { matching: ids, maxDistance: RADIUS })).find(
          (p) => !skipped.has(p.toString()) && fromTheGround(bot, p) && !inHomeShell(bot.site?.(), p),
        );
        if (!spot) {
          // None left around: go and look further, unless some are there but out of reach.
          try {
            if (!skipped.size && (await seek(bot, ids, block, shouldStop))) continue;
          } catch (error) {
            // Whatever stopped the search, the bot may be deep in a mine: it comes back up below.
            if (error instanceof Alarmed) alarmed = error.message;
            else reason = error.message;
          }
          break;
        }
        const target = bot.blockAt(spot);
        const problem = await equipFor(bot, target);
        if (problem) return done ? `Broke ${done} ${block}, then: ${problem}` : problem;
        try {
          if (bot.entity.position.y - spot.y > DEEP) await digDown(bot, spot.y + 2, `the ${block}`, shouldStop);
          await travel(
            bot,
            new GoalBreak(target.position, bot.world),
            `the ${block} at ${spot}`,
            20000 + 1500 * Math.abs(target.position.y - bot.entity.position.y),
          );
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
      if (!alarmed && bot.entity.position.y < ground - MINE) {
        try {
          await climbTo(bot, ground);
        } catch (error) {
          if (error instanceof Alarmed) alarmed = alarm(bot) ?? error.message;
          else reason = error.message;
        }
      }
      if (alarmed) {
        const got = gainedSince(bot, before);
        return `Interrupted after ${done} ${block}${got ? ` (picked up ${got})` : ""}: ${alarmed}.`;
      }
      if (!done)
        throw new Error(
          skipped.size
            ? `I could not get any ${block} (${reason}).`
            : `I looked for ${block} and found none yet${reason ? ` (${reason})` : ""}: I will carry on from here next time.`,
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

    smelt_item({ item, count = 1 }) {
      return smelt(bot, item, count, { home, shouldStop });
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

    // Only when the monsters are stronger than the bot, the time to recover: in the finished house if it
    // is near, behind a closed door, otherwise in an emergency shelter of blocks. Then back to work.
    async take_shelter() {
      if (!sensors(bot).danger) return "No monster here is stronger than me: I keep working and defend myself.";
      const started = Date.now();
      const placed = [];
      runs = 0;
      // Zombies alone are fought where they are, from a pillar: running home would only lose time.
      const { origin } = refuge(bot) ?? {};
      const close = origin && Math.hypot(bot.entity.position.x - origin.x, bot.entity.position.z - origin.z) < CLOSE_TO_HOME;
      const house = close || nextTactic() !== "tower" ? refuge(bot) : null;
      if (house) {
        const door = new Vec3(house.origin.x + Math.floor(house.width / 2), house.origin.y, house.origin.z);
        const inside = door.offset(0, 0, Math.floor(house.depth / 2));
        await travel(bot, new goals.GoalBlock(inside.x, inside.y, inside.z), "the inside of my house", 60000, { watch: false });
        await closeDoor(door);
      }
      // It leaves healed, not just when the monsters are out of sight, as long as staying does heal it.
      const heals = () => bot.food >= 18 || Boolean(bestFood(bot));
      const besieged = () => onPillar(placed) && hostilesNear(bot, ROOM_TO_BUILD).length > 0; // it wins from up there
      const recovering = () => besieged() || !canGoOut(bot) || (sensors(bot).health < RECOVERED && (heals() || sensors(bot).enemyDistance < DANGER_DISTANCE));
      while (recovering() && Date.now() - started < SHELTER_MAX_MS && !shouldStop()) {
        const fighting = !house && (await holdOut(placed));
        await sleep(fighting ? 500 : 2000);
      }
      const where = house ? "in my house" : burrow ? "in a hole" : placed.length ? "on my blocks" : "at a distance";
      await takeBack(placed);
      return `Sheltered ${where} for ${Math.round((Date.now() - started) / 1000)} s, health ${sensors(bot).health}/20: back to work.`;
    },

    // The bot's own house, always at the same place: each call places what the materials allow
    // and the next call carries on, so the house grows as the bot gathers.
    async build_home({ width = 5, depth = 5, height = 3, material = "planks" }) {
      material = String(material)
        .toLowerCase()
        .replace(/^minecraft:/, "");
      if (!placeable(material)) throw new Error(`I don't know the block ${material}.`);
      const saved = home?.get();
      // Never smaller than it already is: it may have grown on its own to hold its furniture.
      const least = saved?.built ?? saved?.size;
      const atLeast = (value, now = 0) => Math.max(Number(value), now);
      const plan = homePlan({
        width: atLeast(width, least?.width),
        depth: atLeast(depth, least?.depth),
        height: atLeast(height, least?.height),
        material,
      });
      const size = `${plan.size.x}x${plan.size.z}, walls ${plan.size.y - 1} high`;
      let origin = saved?.origin ? new Vec3(saved.origin.x, saved.origin.y, saved.origin.z) : frontOrigin(bot);
      // Too far, nothing of the house can be seen: every block would count as missing.
      if (!bot.blockAt(origin)) await travel(bot, new goals.GoalNear(origin.x, origin.y, origin.z, 8), "my house", 60000);
      // Anchored once, on the ground rather than at the bot's feet (it may stand on a bump). Never again:
      // the house's own foundation would then count as missing ground and sink it one block per pass.
      if (!saved?.grounded) {
        origin = new Vec3(origin.x, groundLevel(bot, origin, plan.size, material), origin.z);
        home?.set({ origin: { x: origin.x, y: origin.y, z: origin.z }, grounded: true, built: saved?.built ?? null });
      }
      const spots = decorSpots({ origin, built: { width: plan.size.x, depth: plan.size.z } });
      const blocks = [...foundation(bot, origin, plan.size, material), ...floorToLay(origin, plan.floor), ...plan.blocks];
      const short = () => blocks.filter((b) => !stands(origin.offset(b.x, b.y, b.z), b.block)).length - countItem(material);
      // The logs it carries become the planks it lacks.
      const log = logOf(material);
      if (log && countItem(log) && short() > 0) await craft(bot, material, Math.min(short(), countItem(log) * 4)).catch(() => {});
      const target = { width: plan.size.x, depth: plan.size.z, height: plan.size.y - 1, material };
      const { built } = saved ?? {};
      if (built && (target.width > built.width || target.depth > built.depth || target.height > built.height)) {
        // A house with open walls protects nobody: they come down only once the bot carries what it takes.
        if (short() > 0 && bot.game?.gameMode !== "creative") {
          const waiting = `House ${size}: waiting for ${material}, ${short()} more before I open the walls of my ${built.width}x${built.depth} house.`;
          // Fetches it itself, a load per call: the plan's own stock of wood is too small for this.
          return `${waiting} ${await gather({ block: log ?? (material === STRONG ? "stone" : material), count: 8 })}`;
        }
        home.set({ ...home.get(), built: null, size: target });
      }
      const { placed, total, skipped, missing, stopped, done, reason } = await buildAt(origin, blocks, {
        clear: plan.clear,
        partial: true,
        // The door moves when the house grows: furniture now in the way is taken back, the rest stays.
        keep: (p) => spots.some((s) => s.x === p.x && s.y === p.y && s.z === p.z),
      });
      // The door comes last: walls and roof first, then 6 planks for the door.
      let doorProblem = null;
      if (done) doorProblem = await placeDoor(origin.offset(plan.door.x, plan.door.y, plan.door.z)).catch((e) => e.message);
      if (done && !doorProblem) {
        home?.set({ ...home.get(), built: target, size: target });
        return `My house is ${size} at ${origin}, door included.${placed ? ` I placed ${placed} blocks.` : ""}`;
      }
      if (done) return `House ${size}: walls and roof done; the door is missing (${doorProblem}).`;
      if (stopped) return `Stopped after placing ${placed} blocks of my house${reason ? `: ${reason}` : ""}.`;
      const left = [missing && `${missing} more ${material}`, skipped.length && `${skipped.length} blocks I could not place: ${skipped[0]}`]
        .filter(Boolean)
        .join(" and ");
      // Waiting for blocks is not a failure: the next pass carries on once the bot has gathered more.
      if (!placed && missing) return `House ${size}: waiting for ${material}, ${missing} still to place.`;
      return `House ${size}: ${total - missing - skipped.length} of ${total} blocks in place (${placed} just now); still needs ${left}.`;
    },

    async decorate_home({ item, count = 1 }) {
      if (!DECOR.includes(item)) throw new Error(`I can put these in my house: ${DECOR.join(", ")}.`);
      const saved = home?.get();
      if (!saved?.built && saved?.size) return build(saved.size); // being enlarged: that comes first
      if (!saved?.built) return "My house is not finished yet: the decoration comes after.";
      const nameAt = (p) => bot.blockAt(new Vec3(p.x, p.y, p.z))?.name;
      const door = saved.origin.x + Math.floor(saved.built.width / 2);
      const enter = (z) => travel(bot, new goals.GoalBlock(door, saved.origin.y, z), "the inside of my house", 60000);
      let placed = 0;
      for (;;) {
        if (nameAt(decorSpots(saved)[0]) === undefined) await enter(saved.origin.z + 1); // too far to see it
        if (countDecor(saved, nameAt)[item] >= count) break;
        const spot = decorSpots(saved).find((p) => nameAt(p) === "air");
        // Room first, then the item: making it can take the bot outside, to a table or for stone.
        if (!spot) return makeRoom(saved.built, countDecor(saved, nameAt), item, count);
        if (!countItem(item)) await craft(bot, item, 1);
        await enter(saved.origin.z + 1);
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
      // The floor first: a hole in it is repaired, and an older house gets the one it never had.
      const floor = () => floorToLay(origin, homePlan({ ...built, material: "planks" }).floor);
      const toLay = floor().length;
      if (toLay) {
        const log = countItem("planks") < toLay && countItem("log");
        if (log) await craft(bot, "planks", Math.min(toLay, log * 4)).catch(() => {});
        if (!countItem("planks")) return gather({ block: "log", count: 3 });
        await buildAt(origin, floor(), { partial: true });
        if (floor().length >= toLay) throw new Error("I could not lay the floor of my house this time.");
        return `Floor of my house: ${toLay - floor().length} planks laid.`;
      }
      const { blocks } = homePlan({ ...built, material: STRONG });
      const weak = () => blocks.filter((b) => bot.blockAt(origin.offset(b.x, b.y, b.z))?.name !== STRONG).length;
      const before = weak();
      if (!before) return null;
      if (countItem(STRONG) <= STONE_RESERVE) return gather({ block: "stone", count: 8 });
      await buildAt(origin, blocks, { partial: true, max: 8, reserve: STONE_RESERVE });
      const left = weak();
      if (left >= before) throw new Error("I could not reinforce my house this time.");
      return `House reinforced: ${blocks.length - left} of ${blocks.length} blocks are stone.`;
    },

    hunt({ count = 2 }) {
      return hunt(bot, count, shouldStop);
    },

    explore() {
      return explore(bot, home, shouldStop);
    },

    say({ message }) {
      bot.chat(chatLine(message));
      return "Said it.";
    },
  };

  const { dig_block: gather, build_home: build, take_shelter: hide } = tools;
  // Out of breath: up to the air before anything else, or every action would stop at once.
  for (const name of [
    "go_to",
    "come_to_player",
    "dig_block",
    "craft_item",
    "smelt_item",
    "build_home",
    "build_plan",
    "decorate_home",
    "take_shelter",
    "explore",
    "hunt",
  ]) {
    const work = tools[name];
    tools[name] = async (args) => {
      await surface(bot);
      // Never starts a job under the blows of stronger monsters: safe first.
      if (name !== "take_shelter" && tooFarTonight(bot)) await goHome().catch(() => {});
      const hid = name !== "take_shelter" && outmatched(bot) ? `${await hide()} ` : "";
      const result = await work(args);
      return hid && typeof result === "string" ? hid + result : result;
    };
  }

  // At nightfall, far away: back to the house first, and the work goes on around it.
  async function goHome() {
    const { x, y, z } = bot.home().origin;
    await travel(bot, new goals.GoalNear(x, y, z, 8), "my house for the night", 90000);
  }

  // The house is full: it grows until `count` of the item fit.
  async function makeRoom(built, furniture, item, count) {
    const total = Object.values({ ...furniture, [item]: count }).reduce((a, b) => a + b, 0);
    const size = sizeFor(built, total);
    if (!size || size.width === built.width) throw new Error(`There is no room left for ${count} ${item} in my ${built.width}x${built.depth} house.`);
    return build({ ...size, material: built.material });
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
const SHELTER_MAX_MS = 2 * 60 * 1000;
const RECOVERED = 18; // health at which the bot leaves its shelter
const SAFE_DISTANCE = 20;
const CLOSE_TO_HOME = 24;
const DIG_IN_MS = 4000;
const ROOM_TO_BUILD = 7;
const MAX_RUNS = 2;
const SHORE = 16;
const EDGE = 3;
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
  bot.placing = true; // the hand is taken: no sword until the block is down
  try {
    await bot.equip(item, "hand");
    for (const [dx, dy, dz] of FACES) {
      const neighbour = bot.blockAt(pos.offset(dx, dy, dz));
      if (canLeanOn(neighbour)) return await bot.placeBlock(neighbour, { x: -dx, y: -dy, z: -dz });
    }
  } finally {
    bot.placing = false;
  }
  throw new Error("nothing to lean on");
}
