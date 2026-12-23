import { test } from "node:test";
import assert from "node:assert/strict";
import { ApprovalGate } from "../src/classroom/approval.js";
import { normalize } from "../src/agent/config.js";
import { Hub } from "../src/classroom/hub.js";
import { buildMcpServer } from "../src/classroom/mcp.js";

function memoryStore(initial = {}) {
  let config = normalize(initial);
  const listeners = new Set();
  return { get: () => config, set: (c) => ((config = normalize({ ...config, ...c })), listeners.forEach((l) => l(config)), config), onChange: (l) => listeners.add(l) };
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
  assert.deepEqual(hub.activity().map((e) => e.text), ["hi", "Hello!"]);
});

test("the MCP server is closed: School Agent tools only, and none can approve", async () => {
  const hub = new Hub({ store: memoryStore(), gate: new ApprovalGate({ teacher: "Teacher" }) });
  const server = buildMcpServer(hub);
  const names = Object.keys(server._registeredTools).sort();
  assert.deepEqual(names, ["get_activity", "get_agent", "get_status", "look_around", "run_goal", "send_order", "start_goal", "stop", "update_agent", "use_tool"]);
  assert.ok(!names.some((n) => /approv/.test(n)));
});
