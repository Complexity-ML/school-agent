import { test } from "node:test";
import assert from "node:assert/strict";
import { Agent } from "../src/agent/agent.js";
import { ApprovalGate } from "../src/classroom/approval.js";
import { normalize } from "../src/agent/config.js";

const toolCall = (name, args) => ({
  role: "assistant",
  content: null,
  tool_calls: [{ id: "1", type: "function", function: { name, arguments: JSON.stringify(args) } }],
});

function fakeClient(messages, requests) {
  return { chat: { completions: { create: async (r) => (requests.push(r), { choices: [{ message: messages.shift() }] }) } } };
}

test("normalize keeps only known tools and sane values", () => {
  const c = normalize({ name: "  ", tools: ["look_around", "rm_rf", "look_around"], creativity: 7, maxSteps: 999, provider: "evil" });
  assert.equal(c.name, "Scout");
  assert.deepEqual(c.tools, ["look_around"]);
  assert.equal(c.creativity, 1);
  assert.equal(c.maxSteps, 50);
  assert.equal(c.provider, "nebius");
});

test("the model only gets the tool cards, the instructions and the chosen model", async () => {
  const requests = [];
  const config = normalize({
    name: "Robo",
    model: "Qwen/Qwen3-30B-A3B-Instruct-2507",
    instructions: "Talk like a pirate.",
    tools: ["look_around"],
    creativity: 0.7,
  });
  const agent = new Agent({
    getConfig: () => config,
    getClient: () => fakeClient([{ role: "assistant", content: "Arr!" }], requests),
    executors: {},
  });
  assert.equal(await agent.handle("Alice", "hi"), "Arr!");
  const r = requests[0];
  assert.equal(r.model, "Qwen/Qwen3-30B-A3B-Instruct-2507");
  assert.equal(r.temperature, 0.7);
  assert.deepEqual(
    r.tools.map((t) => t.function.name),
    ["look_around"],
  );
  assert.match(r.messages[0].content, /Robo/);
  assert.match(r.messages[0].content, /pirate/);
});

test("a tool without a card and a forbidden block are refused", async () => {
  const config = normalize({ tools: ["dig_block"], approval: [], forbiddenBlocks: ["chest"] });
  let ran = 0;
  const agent = new Agent({ getConfig: () => config, getClient: () => null, executors: { dig_block: () => (ran++, "ok"), say: () => (ran++, "ok") } });
  const call = (name, args) => ({ function: { name, arguments: JSON.stringify(args) } });
  assert.match(await agent.run(call("say", { message: "hi" }), "Alice"), /not one of my cards/);
  assert.match(await agent.run(call("dig_block", { block: "Chest" }), "Alice"), /forbid/);
  assert.equal(await agent.run(call("dig_block", { block: "dirt" }), "Alice"), "ok");
  assert.equal(ran, 1);
});

test("the approval card decides which tools wait for the teacher", () => {
  const gate = new ApprovalGate({ teacher: "Teacher" });
  assert.equal(gate.needsApproval("go_to", "Alice", ["go_to"]), true);
  assert.equal(gate.needsApproval("dig_block", "Alice", []), false);
});

test("a missing provider key is a clear error", async () => {
  const agent = new Agent({ getConfig: () => normalize({ provider: "openai_compatible" }), getClient: () => null, executors: {} });
  await assert.rejects(agent.handle("Alice", "hi"), /not configured/);
});
