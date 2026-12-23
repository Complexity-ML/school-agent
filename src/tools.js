// The actions the model can call, described in the OpenAI function-calling format
// that Nebius Token Factory accepts, and their Mineflayer implementations.
import pathfinderPkg from "mineflayer-pathfinder";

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
  fn(
    "go_to",
    "Walk to block coordinates.",
    { x: { type: "integer" }, y: { type: "integer" }, z: { type: "integer" } },
    ["x", "y", "z"],
  ),
  fn("stop", "Stop moving and following."),
  fn(
    "dig_block",
    "Find the nearest blocks of a type (for example oak_log, stone, dirt) and break them. Needs teacher approval.",
    { block: { type: "string" }, count: { type: "integer", minimum: 1, maximum: 16 } },
    ["block"],
  ),
  fn(
    "place_block",
    "Place a block from the inventory next to the bot. Needs teacher approval.",
    { block: { type: "string" } },
    ["block"],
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

export function makeExecutors(bot) {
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
      return `Position ${p.x} ${p.y} ${p.z}. Players: ${players.join(", ") || "none"}. Blocks nearby: ${blocks.join(", ")}.`;
    },

    inventory() {
      const items = bot.inventory.items().map((i) => `${i.name} x${i.count}`);
      return items.length ? items.join(", ") : "The inventory is empty.";
    },

    async come_to_player({ player: name }) {
      const p = player(name).position;
      await bot.pathfinder.goto(new goals.GoalNear(p.x, p.y, p.z, 2));
      return `Arrived next to ${name}.`;
    },

    follow_player({ player: name }) {
      bot.pathfinder.setGoal(new goals.GoalFollow(player(name), 2), true);
      return `Following ${name}.`;
    },

    async go_to({ x, y, z }) {
      await bot.pathfinder.goto(new goals.GoalBlock(x, y, z));
      return `Arrived at ${x} ${y} ${z}.`;
    },

    stop() {
      bot.pathfinder.setGoal(null);
      return "Stopped.";
    },

    async dig_block({ block, count = 1 }) {
      const id = blockId(block);
      let done = 0;
      for (let i = 0; i < count; i++) {
        const target = bot.findBlock({ matching: id, maxDistance: RADIUS });
        if (!target) break;
        await bot.pathfinder.goto(new goals.GoalLookAtBlock(target.position, bot.world));
        await bot.dig(target);
        done++;
      }
      return done ? `Broke ${done} ${block}.` : `No ${block} within ${RADIUS} blocks.`;
    },

    async place_block({ block }) {
      const item = bot.inventory.items().find((i) => i.name === block);
      if (!item) throw new Error(`I have no ${block}.`);
      await bot.equip(item, "hand");
      const below = bot.blockAt(bot.entity.position.offset(1, -1, 0));
      if (!below || below.name === "air") throw new Error("Nothing solid to build on in front of me.");
      await bot.placeBlock(below, { x: 0, y: 1, z: 0 });
      return `Placed ${block}.`;
    },

    say({ message }) {
      bot.chat(message);
      return "Said it.";
    },
  };
}
