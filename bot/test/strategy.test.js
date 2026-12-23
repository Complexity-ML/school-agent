import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { Strategies, parseMoves, parseWhen } from "../src/bot/strategy.js";
import { SENSORS, sensors } from "../src/bot/survival.js";
import { escape, makeTactics } from "../src/bot/tactics.js";

const calm = { ...sensors({}), blocks: 10 };
const store = (now) => new Strategies(SENSORS, now);

test("a tactic is a list of moves, in English or in French", () => {
  assert.deepEqual(parseMoves("flee 12, pillar\nfight"), [
    { name: "flee", amount: 12 },
    { name: "pillar", amount: undefined },
    { name: "fight", amount: 60 },
  ]);
  assert.deepEqual(
    parseMoves("reculer 500 → pilier → frapper").map((m) => [m.name, m.amount]),
    [
      ["flee", 40],
      ["pillar", undefined],
      ["fight", 60],
    ],
    "kept within bounds",
  );
  assert.throws(() => parseMoves("teleport"), /don't know the move "teleport"/);
  assert.throws(() => parseMoves(" "), /Write the moves/);
});

test("a rule compares sensors, joined by and", () => {
  const s = store();
  s.arm({ when: "input.sensors.zombies >= 3 and zombies == monsters", moves: "pillar" });
  assert.equal(s.match({ ...calm, zombies: 3, monsters: 3 })?.moves, "pillar");
  assert.equal(s.match({ ...calm, zombies: 3, monsters: 4 }), null);
  assert.throws(() => parseWhen("dragons > 1", SENSORS), /no sensor "dragons"/);
  assert.throws(() => parseWhen("zombies", SENSORS), /can't read/);
});

test("without a card there is no strategy", () => {
  assert.equal(store().match({ ...calm, danger: true, monsters: 9 }), null);
});

test("the plan comes first, then the agent; a failed tactic leaves its place to the next", () => {
  let now = 1000;
  const s = store(() => now);
  s.arm({ when: "danger == true", moves: "burrow" }, "agent");
  s.arm({ when: "zombies > 0", moves: "pillar" });
  const seen = { ...calm, danger: true, zombies: 1, monsters: 1 };
  const first = s.match(seen);
  assert.equal(first.moves, "pillar");
  s.ended(first, { seconds: 1, healthBefore: 20, healthAfter: 18, against: [], failed: "no room" });
  assert.equal(s.match(seen).moves, "burrow");
  now += 60000;
  assert.equal(s.match(seen).moves, "pillar");
});

test("a card removed from the plan or edited takes its strategy away after a full cycle", () => {
  let now = 0;
  const s = store(() => ++now);
  const cycle = (...rules) => rules.forEach((when) => s.arm({ when, moves: "flee" }));
  cycle("zombies > 1", "archers > 1", "hurt == true");
  cycle("zombies > 1", "archers > 1", "hurt == true");
  assert.equal(s.plan.length, 3);
  cycle("zombies > 1", "hurt == true");
  cycle("zombies > 1", "hurt == true");
  assert.deepEqual(
    s.plan.map((p) => p.when),
    ["zombies > 1", "hurt == true"],
  );
});

test("a death is kept for the agent, with the tactic that was played", () => {
  const s = store();
  s.current = s.arm({ when: "danger == true", moves: "fight" });
  s.died({ healthBefore: 4, against: ["zombie x2"] });
  assert.deepEqual([s.state().deaths, s.state().toReview, s.fights[0].moves], [1, 1, "fight"]);
  s.arm({ when: "zombies > 1", moves: "pillar" }, "agent");
  assert.equal(s.state().toReview, 0, "reviewed");
});

test("playing: the moves run in order and say how it ended", async () => {
  const strategies = store();
  strategies.arm({ when: "hungry == true", moves: "home" });
  const bot = { entity: { position: new Vec3(0, 64, 0) }, entities: {}, health: 20, food: 8, inventory: { items: () => [] } };
  const tactics = makeTactics(bot, { strategies });
  assert.match(await tactics.play(), /it failed \(my house is not finished\)/);
  assert.equal(await tactics.play(), null, "paused after a failure: the work goes on");
  assert.equal(JSON.parse(tactics.report()).fights.length, 1);
});

test("a strategy of a zone comes first there, and only there", () => {
  const s = store();
  s.arm({ when: "zombies > 0", moves: "flee" });
  s.zone = "mine";
  s.arm({ when: "zombies > 0", moves: "walls, rest", where: "zone" });
  const seen = { ...calm, zombies: 1 };
  assert.equal(s.match(seen).moves, "walls, rest");
  s.zone = "wood";
  assert.equal(s.match(seen).moves, "flee");
});

test("it runs straight away from the monster, round walls, holes and water", () => {
  const world = (at) => (p) => at[`${p.x},${p.y},${p.z}`] ?? { name: p.y < 64 ? "dirt" : "air", boundingBox: p.y < 64 ? "block" : "empty" };
  const [from, foe] = [new Vec3(0.5, 64, 0.5), new Vec3(-2.5, 64, 0.5)];
  const wall = { name: "stone", boundingBox: "block" };
  const near = (way, x, z) => assert.ok(Math.hypot(way.x - x, way.z - z) < 0.01, `${way.x} ${way.z}`);
  near(escape(from, foe, world({})), 1, 0);
  assert.equal(escape(from, foe, world({ "1,64,0": wall })).step, true, "one block: it jumps on it");
  near(escape(from, foe, world({ "1,64,0": wall, "1,65,0": wall })), Math.SQRT1_2, Math.SQRT1_2);
  near(escape(from, foe, world({ "1,63,0": { name: "lava", boundingBox: "empty" } })), Math.SQRT1_2, Math.SQRT1_2);
});

test("the strategist agent reads the fights and arms a strategy after those of the plan", async () => {
  const { Agent } = await import("../src/agent/agent.js");
  const { makeExecutors } = await import("../src/bot/tools.js");
  const strategies = store();
  strategies.arm({ when: "zombies > 4", moves: "pillar" });
  strategies.died({ healthBefore: 6, against: ["zombie x2"] });
  const bot = { entity: { position: new Vec3(0, 64, 0) }, entities: {}, health: 20, food: 20, inventory: { items: () => [] } };
  const call = (name, args) => ({
    choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: name, function: { name, arguments: JSON.stringify(args) } }] } }],
  });
  const heard = [];
  const script = [
    call("fights", {}),
    call("strategy", { when: "zombies >= 2", moves: "teleport" }),
    call("strategy", { when: "zombies >= 2", moves: "walls, rest" }),
    call("finish", { summary: "Learned." }),
  ];
  const client = { chat: { completions: { create: async ({ messages }) => (heard.push(messages.at(-1).content), script.shift()) } } };
  const agent = new Agent({ client, model: "mock", executors: makeExecutors(bot, { strategies }) });
  const tools = ["fights", "strategy"].map((name) => ({ name, args: {} }));
  assert.equal(await agent.handle("plan", "learn", { autonomous: true, tools }), "Learned.");
  assert.match(heard[1], /"result":"died"/);
  assert.match(heard[2], /don't know the move "teleport"/, "it is told what went wrong");
  assert.deepEqual(
    strategies.list().map((s) => [s.from, s.moves]),
    [
      ["plan", "pillar"],
      ["agent", "walls, rest"],
    ],
  );
  assert.equal(strategies.state().toReview, 0);
});

test("hurt with nothing to eat, it does not hide for nothing: the work goes on", async () => {
  const strategies = store();
  strategies.arm({ when: "hurt == true", moves: "rest" });
  const bot = { entity: { position: new Vec3(0, 64, 0) }, entities: {}, health: 6, food: 14, inventory: { items: () => [] } };
  const tactics = makeTactics(bot, { strategies });
  const started = Date.now();
  assert.match(await tactics.play(), /health 6 to 6/);
  assert.ok(Date.now() - started < 12000, "a short stop");
  assert.equal(strategies.match(sensors(bot)), null, "it goes and finds food");
});

test("air goes before every other strategy, and is tried again at once", () => {
  const s = store();
  s.zone = "mine";
  s.arm({ when: "monsters >= 1", moves: "burrow", where: "zone" });
  const air = s.arm({ when: "underwater == true and oxygen < 16", moves: "nager, miner vers le haut, nager" });
  assert.equal(air.moves, "swim, dig_up, swim");
  const drowning = { ...calm, monsters: 1, underwater: true, oxygen: 8 };
  assert.equal(s.match(drowning), air);
  s.ended(air, { seconds: 5, healthBefore: 9, healthAfter: 7, against: [], failed: "no luck", still: true });
  assert.equal(s.match(drowning), air, "no pause: there is no air to wait with");
});
