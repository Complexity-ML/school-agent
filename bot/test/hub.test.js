import { test } from "node:test";
import assert from "node:assert/strict";
import { ApprovalGate } from "../src/classroom/approval.js";
import { normalize } from "../src/agent/config.js";
import { Hub } from "../src/classroom/hub.js";
import { buildMcpServer } from "../src/classroom/mcp.js";

function memoryStore(initial = {}) {
  let config = normalize(initial);
  const listeners = new Set();
  return {
    get: () => config,
    set: (c) => ((config = normalize({ ...config, ...c })), listeners.forEach((l) => l(config)), config),
    onChange: (l) => listeners.add(l),
  };
}

// A fake agent whose run we control from the test.
function controllableAgent() {
  let release;
  const seen = {};
  return {
    seen,
    finish: (answer) => release(answer),
    async handle(_requester, _text, options) {
      seen.options = options;
      options.onStep({ kind: "start", step: 1, name: "look_around", args: "{}" });
      options.onStep({ kind: "tool", step: 1, name: "look_around", args: "{}", result: "Trees nearby." });
      options.onStep({ kind: "start", step: 2, name: "dig_block", args: "{}" });
      return new Promise((resolve) => (release = resolve));
    },
    async run() {
      return "ok";
    },
  };
}

test("status shows the run, the step and each card's state", async () => {
  const hub = new Hub({ store: memoryStore(), gate: new ApprovalGate({ teacher: "Teacher" }) });
  const agent = controllableAgent();
  hub.attach(agent, {});
  const done = hub.submit("Alice", "get wood", { mode: "auto" });
  await new Promise((r) => setTimeout(r, 0));
  const s = hub.status();
  assert.equal(s.running, true);
  assert.equal(s.mode, "auto");
  assert.equal(s.step, 2);
  assert.equal(s.cards.look_around.status, "ok");
  assert.equal(s.cards.dig_block.status, "running");
  agent.finish("Got it.");
  assert.equal(await done, "Got it.");
  assert.equal(hub.status().running, false);
});

test("a message sent during a mission goes to the agent's inbox", async () => {
  const hub = new Hub({ store: memoryStore(), gate: new ApprovalGate({ teacher: "Teacher" }) });
  const agent = controllableAgent();
  hub.attach(agent, {});
  const done = hub.submit("Alice", "get wood", { mode: "auto" });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(await hub.submit("Teacher", "take birch instead"), "Message passed to the agent.");
  assert.deepEqual(agent.seen.options.inbox(), [{ from: "Teacher", text: "take birch instead" }]);
  agent.finish("ok");
  await done;
});

test("every event reaches subscribers and activity", async () => {
  const hub = new Hub({ store: memoryStore(), gate: new ApprovalGate({ teacher: "Teacher" }) });
  const seen = [];
  hub.subscribe((e) => seen.push(e.type));
  hub.attach({ handle: async () => "Hello!", run: async () => "" }, {});
  await hub.submit("Bob", "hi");
  assert.ok(seen.includes("you") && seen.includes("bot") && seen.includes("status"));
  assert.deepEqual(
    hub.activity().map((e) => e.text),
    ["hi", "Hello!"],
  );
});

test("the MCP server is closed: School Agent tools only, and none can approve", async () => {
  const hub = new Hub({ store: memoryStore(), gate: new ApprovalGate({ teacher: "Teacher" }) });
  const server = buildMcpServer(hub);
  const names = Object.keys(server._registeredTools).sort();
  assert.deepEqual(names, [
    "chat",
    "get_activity",
    "get_agent",
    "get_state",
    "get_status",
    "look_around",
    "run_goal",
    "send_order",
    "start_goal",
    "stop",
    "update_agent",
    "use_tool",
  ]);
  assert.ok(!names.some((n) => /approv/.test(n)));
});

test("order() returns the tools the agent used, in order", async () => {
  const hub = new Hub({ store: memoryStore(), gate: new ApprovalGate({ teacher: "Teacher" }) });
  const agent = controllableAgent();
  hub.attach(agent, {}, { ping: async () => true });
  const pending = hub.order("Alice", "get wood", { plan: true });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(agent.seen.options.plan, true);
  agent.finish("Done.");
  const { ok, result, steps } = await pending;
  assert.equal(ok, true);
  assert.equal(result, "Done.");
  assert.deepEqual(steps, [{ name: "look_around", args: {}, result: "Trees nearby." }]);
});

test("order() fails at once when Minecraft does not answer the ping", async () => {
  const hub = new Hub({ store: memoryStore(), gate: new ApprovalGate({ teacher: "Teacher" }) });
  hub.attach(controllableAgent(), {}, { ping: async () => false });
  const { ok, result } = await hub.order("Alice", "hello");
  assert.equal(ok, false);
  assert.match(result, /ping/);
});

test("detach() leaves the hub without an agent until the bot connects again", async () => {
  const hub = new Hub({ store: { get: () => ({ name: "Scout" }), onChange: () => {} }, gate: {} });
  hub.attach({}, {}, { ping: async () => true });
  hub.detach();
  const result = await hub.useTool("me", "look_around");
  assert.equal(result.ok, false);
  assert.match(result.result, /not connected/);
});

test("useTool() returns the bot's state after the tool, for the cards' conditions", async () => {
  const hub = new Hub({ store: memoryStore(), gate: new ApprovalGate({ teacher: "Teacher" }) });
  hub.attach(controllableAgent(), {}, { ping: async () => true, state: () => ({ inventory: { oak_log: 3 }, health: 20 }) });
  const { ok, state } = await hub.useTool("me", "dig_block", { block: "oak_log" });
  assert.equal(ok, true);
  assert.deepEqual(state, { inventory: { oak_log: 3 }, health: 20 });
});

test("an Agent card's settings reach the agent; running out of actions is not a success", async () => {
  const hub = new Hub({ store: memoryStore(), gate: new ApprovalGate({ teacher: "Teacher" }) });
  const agent = controllableAgent();
  hub.attach(agent, {}, { ping: async () => true, state: () => ({ health: 12 }) });
  const run = buildMcpServer(hub)._registeredTools.run_goal;
  const tools = [{ name: "eat", args: {} }];
  const pending = run.handler({ goal: "survive", tools, maxSteps: 3 });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual([agent.seen.options.tools, agent.seen.options.maxSteps, agent.seen.options.autonomous], [tools, 3, true]);
  assert.equal(hub.status().maxSteps, 3);
  agent.finish("I stopped after 3 steps without finishing the goal.");
  const { structuredContent } = await pending;
  assert.equal(structuredContent.ok, false);
  assert.equal(structuredContent.state.health, 12);
});
