import { test } from "node:test";
import assert from "node:assert/strict";
import { Agent } from "../src/agent/agent.js";
import { ApprovalGate } from "../src/classroom/approval.js";
import { ALL_TOOLS, normalize } from "../src/agent/config.js";

// An agent whose rule card makes dig_block and place_block wait for the teacher.
const withApproval = () => normalize({ tools: ALL_TOOLS, approval: ["dig_block", "place_block"], forbiddenBlocks: [] });

// A fake Token Factory client that replays scripted model messages.
function scriptedClient(messages) {
  const calls = [];
  return {
    calls,
    chat: {
      completions: {
        create: async (request) => {
          calls.push(structuredClone(request.messages));
          return { choices: [{ message: messages.shift() }] };
        },
      },
    },
  };
}

const toolCall = (id, name, args) => ({
  role: "assistant",
  content: null,
  tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
});

test("runs a safe tool and returns the model's answer", async () => {
  const client = scriptedClient([toolCall("1", "come_to_player", { player: "Alice" }), { role: "assistant", content: "On my way, Alice!" }]);
  const seen = [];
  const agent = new Agent({
    client,
    model: "m",
    executors: { come_to_player: (a) => (seen.push(a), "Arrived next to Alice.") },
  });
  assert.equal(await agent.handle("Alice", "come here"), "On my way, Alice!");
  assert.deepEqual(seen, [{ player: "Alice" }]);
  const toolMessage = client.calls[1].at(-1);
  assert.equal(toolMessage.role, "tool");
  assert.equal(toolMessage.content, "Arrived next to Alice.");
});

test("with the approval card, a student's action waits for the teacher", async () => {
  const gate = new ApprovalGate({ teacher: "Teacher" });
  const client = scriptedClient([toolCall("1", "dig_block", { block: "oak_log", count: 2 }), { role: "assistant", content: "Done." }]);
  let dug = false;
  const asked = [];
  const agent = new Agent({ client, model: "m", gate, getConfig: withApproval, executors: { dig_block: () => ((dug = true), "Broke 2 oak_log.") } });
  const pending = agent.handle("Alice", "cut two trees", { ask: (q) => asked.push(q) });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(asked.length, 1);
  assert.equal(dug, false);
  assert.equal(gate.handleChat("Alice", "yes"), false, "students cannot approve");
  assert.equal(gate.handleChat("Teacher", "yes"), true);
  await pending;
  assert.equal(dug, true);
});

test("a refused action is reported to the model, not executed", async () => {
  const gate = new ApprovalGate({ teacher: "Teacher" });
  const client = scriptedClient([toolCall("1", "place_block", { block: "dirt" }), { role: "assistant", content: "The teacher said no." }]);
  let placed = false;
  const agent = new Agent({ client, model: "m", gate, getConfig: withApproval, executors: { place_block: () => ((placed = true), "ok") } });
  const pending = agent.handle("Bob", "place dirt");
  await new Promise((r) => setTimeout(r, 0));
  gate.handleChat("Teacher", "no");
  assert.equal(await pending, "The teacher said no.");
  assert.equal(placed, false);
  assert.match(client.calls[1].at(-1).content, /did not approve/);
});

test("nothing waits by default; the teacher's own requests never wait", () => {
  const gate = new ApprovalGate({ teacher: "Teacher" });
  assert.equal(gate.needsApproval("dig_block", "Alice"), false, "mining is free by default");
  assert.equal(gate.needsApproval("dig_block", "Alice", ["dig_block"]), true);
  assert.equal(gate.needsApproval("dig_block", "Teacher", ["dig_block"]), false);
  assert.equal(gate.needsApproval("look_around", "Alice", ["dig_block"]), false);
});

test("unknown tools and bad arguments do not crash the loop", async () => {
  const client = scriptedClient([
    { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "fly", arguments: "{" } }] },
    { role: "assistant", content: "I can't fly." },
  ]);
  const agent = new Agent({ client, model: "m", executors: {} });
  assert.equal(await agent.handle("Alice", "fly"), "I can't fly.");
  assert.match(client.calls[1].at(-1).content, /Unknown tool/);
});

test("autonomous mode chains steps and ends with finish", async () => {
  const client = scriptedClient([
    { ...toolCall("1", "look_around", {}), content: "First I look for trees." },
    toolCall("2", "dig_block", { block: "oak_log", count: 2 }),
    toolCall("3", "finish", { summary: "I collected 2 oak logs." }),
  ]);
  const steps = [];
  const agent = new Agent({
    client,
    model: "m",
    executors: { look_around: () => "Trees nearby.", dig_block: () => "Broke 2 oak_log." },
  });
  const result = await agent.handle("Teacher", "collect wood", { autonomous: true, onStep: (e) => steps.push(e) });
  assert.equal(result, "I collected 2 oak logs.");
  assert.deepEqual(
    steps.filter((s) => s.kind !== "start").map((s) => s.kind + ":" + (s.name ?? s.text)),
    ["think:First I look for trees.", "tool:look_around", "tool:dig_block"],
  );
  assert.ok(client.calls[0][0].content.includes("autonomous mode"));
});

test("autonomous mode stops when aborted", async () => {
  const controller = new AbortController();
  const client = scriptedClient([toolCall("1", "look_around", {}), toolCall("2", "look_around", {})]);
  const agent = new Agent({
    client,
    model: "m",
    executors: { look_around: () => (controller.abort(), "ok") },
  });
  const result = await agent.handle("Teacher", "explore", { autonomous: true, signal: controller.signal });
  assert.equal(result, "Stopped by the teacher.");
  assert.equal(client.calls.length, 1);
});

test("messages sent during a mission reach the model at the next step", async () => {
  const client = scriptedClient([toolCall("1", "look_around", {}), toolCall("2", "finish", { summary: "Switched to birch." })]);
  const queue = [];
  const steps = [];
  const agent = new Agent({ client, model: "m", executors: { look_around: () => (queue.push({ from: "Teacher", text: "take birch instead" }), "ok") } });
  const result = await agent.handle("Alice", "get wood", {
    autonomous: true,
    inbox: () => queue.splice(0),
    onStep: (e) => e.kind !== "start" && steps.push(e.kind),
  });
  assert.equal(result, "Switched to birch.");
  assert.ok(client.calls[1].some((m) => m.role === "user" && m.content.includes("take birch instead")));
  assert.deepEqual(steps, ["tool", "heard"]);
});

test("plan mode chooses tools without running them", async () => {
  const client = scriptedClient([
    toolCall("1", "dig_block", { block: "spruce_log", count: 3 }),
    toolCall("2", "craft_item", { item: "spruce_planks", count: 4 }),
    { role: "assistant", content: "Program: mine 3 logs, then craft planks." },
  ]);
  const ran = [];
  const steps = [];
  const agent = new Agent({
    client,
    model: "m",
    executors: { dig_block: () => ran.push("dig"), craft_item: () => ran.push("craft") },
  });
  const answer = await agent.handle("Alice", "get planks", {
    plan: true,
    onStep: (e) => e.kind === "tool" && steps.push([e.name, e.result]),
  });
  assert.equal(answer, "Program: mine 3 logs, then craft planks.");
  assert.deepEqual(ran, []);
  assert.deepEqual(
    steps.map((s) => s[0]),
    ["dig_block", "craft_item"],
  );
  assert.match(client.calls[0][0].content, /plan mode/);
});

test("counts the provider's tokens and stops when the budget is used up", async () => {
  const messages = [toolCall("1", "look_around", {}), toolCall("2", "look_around", {}), { role: "assistant", content: "Done." }];
  const client = {
    requests: [],
    chat: {
      completions: {
        create: async (request) => {
          client.requests.push(request);
          return { choices: [{ message: messages.shift() }], usage: { prompt_tokens: 700, completion_tokens: 50 } };
        },
      },
    },
  };
  const usage = [];
  let looked = 0;
  const agent = new Agent({
    getClient: () => client,
    getConfig: () => normalize({ tools: ALL_TOOLS, tokenBudget: 1000 }),
    executors: { look_around: () => (looked++, "Trees.") },
  });
  const answer = await agent.handle("Alice", "look", { onStep: (e) => e.kind === "usage" && usage.push(e.tokens) });
  assert.match(answer, /budget \(1000\)/);
  assert.deepEqual(usage, [750, 1500], "750 tokens per call, counted as the provider reports them");
  assert.equal(looked, 1, "the second tool call is not run once the budget is used up");
  assert.ok(
    client.requests.every((r) => r.max_tokens > 0),
    "every call caps the answer",
  );
});

test("one body: acting tools take turns, reading and stopping never wait", async () => {
  const order = [];
  let release;
  const executors = {
    build_plan: () => new Promise((resolve) => (release = () => (order.push("build"), resolve("built")))),
    dig_block: async () => (order.push("dig"), "dug"),
    stop: async () => (order.push("stop"), "stopped"),
  };
  const agent = new Agent({ client: scriptedClient([]), model: "m", executors });
  const call = (name) => agent.run({ function: { name, arguments: "{}" } }, "Teacher", () => {});
  const build = call("build_plan");
  const dig = call("dig_block");
  assert.equal(await call("stop"), "stopped");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ["stop"], "the dig waits for the build");
  release();
  assert.equal(await build, "built");
  assert.equal(await dig, "dug");
  assert.deepEqual(order, ["stop", "build", "dig"]);
  // A failed action does not block the next one.
  executors.dig_block = async () => {
    throw new Error("no tree");
  };
  assert.match(await call("dig_block"), /^Failed: no tree/);
  executors.dig_block = async () => "dug";
  assert.equal(await call("dig_block"), "dug");
});

test("an Agent card's agent only has the tools wired to it, with their settings as defaults", async () => {
  const client = scriptedClient([
    toolCall("1", "dig_block", { count: 2 }), // no block given: the card's setting is used
    toolCall("2", "craft_item", { item: "stick" }), // not wired
    toolCall("3", "finish", { summary: "Done." }),
  ]);
  const offered = [];
  const create = client.chat.completions.create;
  client.chat.completions.create = (request) => (offered.push({ model: request.model, tools: request.tools.map((t) => t.function.name) }), create(request));
  const dug = [];
  const results = [];
  const agent = new Agent({
    client,
    model: "m",
    getConfig: () => normalize({ tools: ALL_TOOLS }),
    executors: { dig_block: (args) => (dug.push(args), "ok"), craft_item: () => assert.fail("not wired") },
  });
  const tools = [{ name: "dig_block", args: { block: "oak_log", count: 5 } }];
  await agent.handle("Alice", "wood", { autonomous: true, tools, model: "chosen", onStep: (e) => e.kind === "tool" && results.push(e.result) });
  assert.deepEqual(offered[0], { model: "chosen", tools: ["dig_block", "finish"] });
  assert.deepEqual(dug, [{ block: "oak_log", count: 2 }]);
  assert.match(results[1], /craft_item is not one of my cards/);
  assert.match(client.calls[0][0].content, /oak_log/);
});

test("the action limit holds even when the model asks for several actions at once", async () => {
  const many = toolCall("1", "look_around", {});
  many.tool_calls = [1, 2, 3, 4].map((i) => ({ ...many.tool_calls[0], id: String(i) }));
  let looks = 0;
  const agent = new Agent({ client: scriptedClient([many]), model: "m", executors: { look_around: () => `look ${++looks}` } });
  assert.match(await agent.handle("Alice", "look", { autonomous: true, maxSteps: 2 }), /stopped after 2 steps/);
  assert.equal(looks, 2);
});

test("a model cut off while thinking is not reported as done", async () => {
  const client = { chat: { completions: { create: async () => ({ choices: [{ message: { role: "assistant", content: "" }, finish_reason: "length" }] }) } } };
  const agent = new Agent({ client, model: "m", executors: {} });
  assert.match(await agent.handle("Alice", "wood", { autonomous: true }), /^I stopped: my model ran out of room/);
});
