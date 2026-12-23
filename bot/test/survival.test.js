import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { alarm, digBlock, eat, placeNearby, outmatched, travel, steadyTool, wantsToEat } from "../src/bot/survival.js";

// A tiny world: a map of "x,y,z" -> block name, air everywhere else.
function fakeBot(world, feet) {
  const placed = [];
  const blockAt = (p) => {
    const name = world.get(`${p.x},${p.y},${p.z}`) ?? "air";
    const boundingBox = ["air", "short_grass", "fern"].includes(name) ? "empty" : "block";
    return { name, boundingBox, position: p, diggable: name !== "bedrock" };
  };
  return {
    placed,
    entity: { position: feet.offset(0.5, 0, 0.5) },
    blockAt,
    equip: async () => {},
    dig: async (block) => world.delete(`${block.position.x},${block.position.y},${block.position.z}`),
    digTime: () => 0,
    stopDigging: () => {},
    inventory: { items: () => [table] },
    placeBlock: async (below) => {
      const target = below.position.offset(0, 1, 0);
      world.set(`${target.x},${target.y},${target.z}`, "crafting_table");
      placed.push(target);
    },
  };
}

const table = { name: "crafting_table" };

test("places on the ground next to the bot", async () => {
  const world = new Map();
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) world.set(`${x},-1,${z}`, "grass_block");
  const bot = fakeBot(world, new Vec3(0, 0, 0));
  const block = await placeNearby(bot, table);
  assert.equal(block.name, "crafting_table");
  assert.equal(block.position.y, 0);
});

test("on a tree top, finds a spot within reach instead of giving up", async () => {
  // the bot stands on one leaves block, with leaves around its feet and air below them
  const world = new Map([["0,-1,0", "spruce_leaves"]]);
  for (const [x, z] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ])
    world.set(`${x},0,${z}`, "spruce_leaves");
  const bot = fakeBot(world, new Vec3(0, 0, 0));
  const block = await placeNearby(bot, table);
  assert.equal(block?.name, "crafting_table");
  assert.ok(bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= 4);
});

test("clears a snow layer before placing", async () => {
  const world = new Map();
  for (let x = -3; x <= 3; x++)
    for (let z = -3; z <= 3; z++) {
      world.set(`${x},-1,${z}`, "grass_block");
      if (x || z) world.set(`${x},0,${z}`, "snow");
    }
  const bot = fakeBot(world, new Vec3(0, 0, 0));
  const block = await placeNearby(bot, table);
  assert.equal(block.name, "crafting_table");
  assert.equal(block.position.y, 0);
});

test("never places in the bot's own feet or head", async () => {
  const world = new Map([["0,-1,0", "stone"]]);
  const bot = fakeBot(world, new Vec3(0, 0, 0));
  assert.equal(await placeNearby(bot, table), null);
  assert.equal(bot.placed.length, 0);
});

test("a trip that never arrives ends with an error, and the pathfinder is stopped", async () => {
  let stopped = false;
  const bot = { pathfinder: { goto: () => new Promise(() => {}), setGoal: (goal) => (stopped = goal === null) } };
  await assert.rejects(travel(bot, {}, "the oak_log", 20), /could not reach the oak_log/);
  assert.ok(stopped);
});

test("a dig the server never confirms ends with an error", async () => {
  let stopped = false;
  const bot = { dig: () => new Promise(() => {}), digTime: () => 0, stopDigging: () => (stopped = true) };
  const started = Date.now();
  await assert.rejects(digBlock(bot, { name: "oak_log" }), /could not break the oak_log/);
  assert.ok(stopped);
  assert.ok(Date.now() - started < 6000);
});

test("blocks at arm's height come before the top of a cut tree", async () => {
  const { reachableFirst } = await import("../src/bot/tools.js");
  const bot = { entity: { position: new Vec3(0, 64, 0) } };
  const floating = new Vec3(3, 71, 3); // 7 up, 8.7 away
  const ground = new Vec3(9, 64, 0); // 9 away, at the feet
  assert.deepEqual(reachableFirst(bot, [floating, ground]), [ground, floating]);
});

test("pushed back to the same spot again and again, the trip is retried without diagonals", async () => {
  const { EventEmitter } = await import("node:events");
  const movements = { allowSprinting: true, getMoveDiagonal: () => "diagonal" };
  const used = [];
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(2.3, 67, 18.73) },
    pathfinder: {
      movements,
      setMovements: (m) => (bot.pathfinder.movements = m),
      setGoal: () => {},
      goto: () => {
        used.push(bot.pathfinder.movements);
        // first trip: the server puts the bot back every tick; second trip arrives
        if (used.length === 1) return new Promise(() => setImmediate(() => Array.from({ length: 20 }, () => bot.emit("forcedMove"))));
        return Promise.resolve();
      },
    },
  });
  await travel(bot, {}, "the log", 1000);
  assert.equal(used.length, 2);
  assert.equal(used[1].allowSprinting, false);
  assert.equal(used[1].getMoveDiagonal(), undefined);
  assert.equal(bot.pathfinder.movements, movements, "normal movements are back");
  assert.equal(bot.listenerCount("forcedMove"), 0);
});

test("a teleport now and then is not a pushback", async () => {
  const { EventEmitter } = await import("node:events");
  let arrive;
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0, 64, 0) },
    pathfinder: { setGoal: () => {}, goto: () => new Promise((r) => (arrive = r)) },
  });
  const trip = travel(bot, {}, "x", 1000);
  await new Promise((r) => setImmediate(r)); // the trip starts once the world is checked
  for (let i = 0; i < 30; i++) {
    bot.entity.position = new Vec3(i, 64, 0); // moving on: each teleport lands somewhere new
    bot.emit("forcedMove");
  }
  arrive();
  await trip;
});

test("a block cell the bot partly stands in counts as occupied", async () => {
  const { occupies } = await import("../src/bot/place.js");
  const feet = new Vec3(18.2, 68, 24.8); // its box reaches into z = 25
  assert.ok(occupies(feet, new Vec3(18, 68, 25)));
  assert.ok(occupies(feet, new Vec3(18, 69, 25)), "head height too");
  assert.ok(!occupies(feet, new Vec3(18, 70, 25)));
  assert.ok(!occupies(feet, new Vec3(16, 68, 25)));
});

test("before moving, the bot waits for the world around it to be loaded", async () => {
  let loaded = false;
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    blockAt: () => (loaded ? { name: "grass_block" } : null),
    waitForChunksToLoad: () => new Promise((r) => setTimeout(() => ((loaded = true), r()), 20)),
    pathfinder: { setGoal: () => {}, goto: async () => assert.ok(loaded, "no trip before the chunks are there") },
  };
  await travel(bot, {}, "x", 1000);
});

test("sensors: night, nearest enemy and danger, read without acting", async () => {
  const { sensors } = await import("../src/bot/survival.js");
  const bot = { entity: { position: new Vec3(0, 64, 0) }, time: { timeOfDay: 6000 }, entities: {} };
  assert.deepEqual(sensors(bot), {
    monsters: 0,
    zombies: 0,
    archers: 0,
    spiders: 0,
    creepers: 0,
    creeperDistance: 999,
    armed: false,
    blocks: 0,
    arrows: 0,
    hasShield: false,
    pickaxe: 0,
    digs: 0,
    canSmelt: false,
    sheltered: false,
    homeDistance: 999,
    farTonight: false,
    odds: 0,
    night: false,
    time: 6000,
    enemy: "none",
    enemyDistance: 99,
    health: 20,
    hurt: false,
    food: 20,
    hungry: false,
    oxygen: 20,
    inWater: false,
    underwater: false,
    onFire: false,
    inventoryFull: false,
    atHome: false,
    danger: false,
    move: "idle",
  });
  bot.entities[1] = { name: "zombie", type: "hostile", position: new Vec3(8, 64, 0) };
  assert.equal(sensors(bot).enemy, "zombie");
  assert.equal(sensors(bot).enemyDistance, 8);
  assert.equal(sensors(bot).danger, false, "one zombie: the bot can take it on");
  bot.entities = {};
  bot.time.timeOfDay = 18000;
  assert.equal(sensors(bot).danger, false, "the night does not stop the work");
});

test("movement sensor: says how the last trip went", async () => {
  const { sensors } = await import("../src/bot/survival.js");
  const bot = { entity: { position: new Vec3(0, 64, 0) }, entities: {}, pathfinder: { setGoal: () => {}, goto: async () => {} } };
  await travel(bot, {}, "the tree", 1000);
  assert.equal(sensors(bot).move, "arrived");
  bot.pathfinder.goto = () => Promise.reject(new Error("No path to the goal!"));
  await assert.rejects(travel(bot, {}, "the moon", 1000));
  assert.equal(sensors(bot).move, "no path");
});

test("sensors: hunger, wounds, home", async () => {
  const { sensors } = await import("../src/bot/survival.js");
  const bot = {
    entity: { position: new Vec3(17.5, 64, 26.5) },
    time: { timeOfDay: 1000 },
    entities: {},
    health: 5,
    food: 9,
    home: () => ({ origin: { x: 16, y: 64, z: 25 }, width: 5, depth: 5 }),
  };
  const s = sensors(bot);
  assert.equal(s.hungry, true);
  assert.equal(s.hurt, true);
  assert.equal(s.atHome, true);
});

const armed = async (...list) => {
  const { Strategies } = await import("../src/bot/strategy.js");
  const { SENSORS } = await import("../src/bot/survival.js");
  const strategies = new Strategies(SENSORS);
  for (const s of list) strategies.arm(s);
  return strategies;
};

test("alarm: only a strategy sent by School Agent interrupts an action", async () => {
  const { alarm } = await import("../src/bot/survival.js");
  const bot = { entity: { position: new Vec3(0, 64, 0) }, entities: { 1: { name: "warden", type: "hostile", position: new Vec3(3, 64, 0) } }, health: 20 };
  assert.equal(alarm(bot), null, "no strategy: the bot does not decide");
  bot.strategies = await armed({ when: "danger == true", moves: "flee" });
  assert.match(alarm(bot), /my strategy applies \(danger == true\)/);
  bot.strategies.current = bot.strategies.all[0];
  assert.equal(alarm(bot), null, "already playing it");
});

test("blocked in front, it breaks what is in the way, never its house", async () => {
  const { clearAhead } = await import("../src/bot/survival.js");
  const run = async (house) => {
    const dug = [];
    const gone = new Set();
    const bot = {
      entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, onGround: true }, // looks north
      blockAt: (p) => {
        const solid = p.z === -1 && p.x === 0 && p.y >= 64 && !gone.has(p.toString());
        return { name: solid ? "bamboo" : "air", boundingBox: solid ? "block" : "empty", position: p };
      },
      dig: async (b) => void (dug.push(b.position), gone.add(b.position.toString())),
      digTime: () => 10,
      stopDigging: () => {},
      inventory: { items: () => [] },
      pathfinder: { movements: { safeToBreak: () => true, exclusionAreasBreak: [() => (house ? 100 : 0)] } },
    };
    const done = await clearAhead(bot);
    return [done, dug.length];
  };
  assert.deepEqual(await run(false), [true, 1]);
  assert.deepEqual(await run(true), [false, 0]);
});

test("an alarm stops a trip and the movement sensor says so", async () => {
  const { sensors, Alarmed } = await import("../src/bot/survival.js");
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    entities: {},
    health: 20,
    strategies: await armed({ when: "monsters >= 1", moves: "flee" }),
    pathfinder: { setGoal: () => {}, goto: () => new Promise(() => {}) },
  };
  const trip = travel(bot, {}, "the tree", 5000);
  setTimeout(() => (bot.entities[1] = { name: "warden", type: "hostile", position: new Vec3(3, 64, 0) }), 50);
  await assert.rejects(trip, (e) => e instanceof Alarmed && /monsters >= 1/.test(e.message));
  assert.equal(sensors(bot).move, "interrupted");
});

test("never places against a block a right-click would open", async () => {
  const { canLeanOn } = await import("../src/bot/survival.js");
  const solid = (name) => ({ name, boundingBox: "block" });
  for (const name of ["crafting_table", "furnace", "chest", "oak_door", "red_bed"]) assert.ok(!canLeanOn(solid(name)), name);
  for (const name of ["dirt", "cobblestone", "oak_planks", "crafter_base"]) assert.ok(canLeanOn(solid(name)), name);
  // a table is the only ground around: no spot rather than an opened window
  const bot = fakeBot(new Map([["1,-1,0", "crafting_table"]]), new Vec3(0, 0, 0));
  assert.equal(await placeNearby(bot, table), null);
});

test("a window opened by accident is closed at once, not the one used to craft", async () => {
  const { EventEmitter } = await import("node:events");
  const { closeStrayWindows } = await import("../src/bot/survival.js");
  const closed = [];
  const bot = Object.assign(new EventEmitter(), { closeWindow: (w) => closed.push(w.id) });
  closeStrayWindows(bot);
  bot.emit("windowOpen", { id: 1 });
  bot.crafting = true;
  bot.emit("windowOpen", { id: 2 });
  assert.deepEqual(closed, [1]);
});

test("the bot hides only from monsters stronger than it, given its health and weapon", () => {
  const bot = { entity: { position: new Vec3(0, 64, 0) }, time: { timeOfDay: 18000 }, entities: {}, health: 20, inventory: { items: () => [] } };
  const face = (...names) => (bot.entities = Object.fromEntries(names.map((name, i) => [i, { name, type: "hostile", position: new Vec3(3 + i, 64, 0) }])));
  assert.equal(outmatched(bot), false, "night alone");
  face("zombie");
  assert.equal(outmatched(bot), false, "bare hands against one zombie");
  bot.health = 14;
  assert.equal(outmatched(bot), true, "bare hands, already losing to a single zombie");
  bot.health = 20;
  face("zombie", "zombie");
  assert.equal(outmatched(bot), true, "bare hands against two: no fight");
  bot.inventory.items = () => [{ name: "stone_pickaxe" }];
  assert.equal(outmatched(bot), false, "a pickaxe is better than nothing");
  bot.inventory.items = () => [{ name: "stone_sword" }];
  face("zombie", "skeleton", "spider");
  assert.equal(outmatched(bot), false, "a stone sword against three");
  bot.health = 10;
  assert.equal(outmatched(bot), true, "the same three at half health");
  face("zombie");
  assert.equal(outmatched(bot), false);
  bot.health = 5;
  assert.equal(outmatched(bot), true, "nearly dead: hide from anything");
  bot.entities = {};
  assert.equal(outmatched(bot), false, "nearly dead but alone: stopping would not heal it");
});

test("a trip that no longer moves is given up in seconds, unless the bot is digging its way", async () => {
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    time: { timeOfDay: 1000 },
    entities: {},
    health: 20,
    targetDigBlock: {},
    pathfinder: { setGoal: () => {}, goto: () => new Promise(() => {}) },
  };
  const started = Date.now();
  setTimeout(() => (bot.targetDigBlock = null), 1500);
  await assert.rejects(travel(bot, {}, "the stone", 20000), /stuck on the way to the stone/);
  const took = Date.now() - started;
  assert.ok(took > 7000 && took < 10000, `${took} ms`);
});

test("digs with the right tool in hand, feet on the ground, whatever the walk left in the hand", async () => {
  const events = [];
  const bot = {
    game: { gameMode: "survival" },
    entity: { position: new Vec3(0, 64, 0), onGround: false },
    heldItem: "dirt",
    inventory: {
      items: () => [
        { name: "dirt", type: 1 },
        { name: "stone_pickaxe", type: 2 },
      ],
    },
    equip: async (item) => void (bot.heldItem = item.name),
    digTime: () => 100,
    dig: async () => void events.push(`${bot.heldItem}, on the ground: ${bot.entity.onGround}`),
  };
  setTimeout(() => (bot.entity.onGround = true), 200);
  await digBlock(bot, { name: "coal_ore", material: "mineable/pickaxe", canHarvest: (type) => type === 2 });
  assert.deepEqual(events, ["stone_pickaxe, on the ground: true"]);
});

test("a bot with no order running plays at once the strategy that applies", async () => {
  const { startWatch } = await import("../src/bot/survival.js");
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    health: 12,
    inventory: { items: () => [] },
    entities: {},
    strategies: await armed({ when: "zombies >= 1", moves: "flee" }),
  };
  let hidden = 0;
  const agent = { idle: true, takeTurn: async (action) => action() };
  const stop = startWatch(bot, { agent, play: async () => ++hidden });
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(hidden, 0, "nothing around");
  bot.entities[1] = { name: "zombie", type: "hostile", position: new Vec3(2, 64, 0) };
  await new Promise((r) => setTimeout(r, 600));
  stop();
  assert.ok(hidden > 0);
});

test("wounded, it eats until its health can come back; unhurt, only when hungry", () => {
  assert.equal(wantsToEat({ health: 3, food: 17 }), true);
  assert.equal(wantsToEat({ health: 3, food: 18 }), false);
  assert.equal(wantsToEat({ health: 20, food: 17 }), false);
  assert.equal(wantsToEat({ health: 20, food: 14 }), true);
});

test("the hand keeps its tool, unless another one is faster; never meat or a sword to dig", () => {
  const item = (type, name) => ({ type, name });
  const [meat, sword, pick, axe] = [item(1, "porkchop"), item(2, "stone_sword"), item(3, "stone_pickaxe"), item(4, "stone_axe")];
  const bot = (heldItem) => ({ heldItem, entity: { effects: {} }, inventory: { items: () => [meat, sword, axe, pick] } });
  const dirt = { digTime: () => 750 };
  const stone = { digTime: (type) => (type === 3 ? 500 : 7500) };
  assert.equal(steadyTool(bot(pick), dirt), pick);
  assert.equal(steadyTool(bot(axe), stone), pick);
  assert.notEqual(steadyTool(bot(meat), dirt), meat);
});

test("a bite puts the tool back in the hand", async () => {
  const pick = { type: 3, name: "stone_pickaxe" };
  const meat = { type: 1, name: "cooked_beef", count: 2 };
  const hand = [];
  const bot = { food: 10, heldItem: pick, inventory: { items: () => [meat, pick] }, equip: async (i) => hand.push(i.name), consume: async () => meat.count-- };
  await eat(bot);
  assert.deepEqual(hand, ["cooked_beef", "stone_pickaxe"]);
});

test("a bite that did not go down is not announced as eaten", async () => {
  const meat = { type: 1, name: "beef", count: 3 };
  const inventory = Object.assign(new EventEmitter(), { items: () => [meat] });
  const bot = { food: 17, heldItem: null, inventory, equip: async () => {}, consume: async () => {} };
  await assert.rejects(eat(bot), /could not finish/);
});

test("too weak for the night: it stays in when its house is near, and works by day", () => {
  const at = new Vec3(0, 64, 0);
  const bot = { entity: { position: at }, entities: {}, health: 4, time: { timeOfDay: 18000 }, home: () => ({ origin: at, width: 5, depth: 5 }) };
  assert.equal(outmatched(bot), true);
  bot.time.timeOfDay = 1000;
  assert.equal(outmatched(bot), false, "by day it goes and finds food");
  bot.time.timeOfDay = 18000;
  bot.health = 15;
  assert.equal(outmatched(bot), false);
  bot.health = 4;
  bot.home = () => null;
  assert.equal(outmatched(bot), false, "no house: staying outside would not help");
});

test("bobbing against a shore is not going forward: it gets out of the water instead", async () => {
  const at = new Vec3(0.5, 60, 0.5);
  const bob = setInterval(() => (at.y = at.y > 60 ? 59 : 61.5), 200);
  const bot = {
    entity: { position: at, isInWater: true, yaw: 0 },
    entities: {},
    blockAt: () => ({ name: "water", boundingBox: "empty" }), // no ledge in reach
    pathfinder: { movements: {}, setMovements: () => {}, setGoal: () => {}, goto: () => new Promise(() => {}) },
  };
  try {
    await assert.rejects(travel(bot, {}, "my house", 60000), /afloat/);
  } finally {
    clearInterval(bob);
  }
});
