import { test } from "node:test";
import assert from "node:assert/strict";
import { Agent } from "../src/agent.js";
import { ApprovalGate } from "../src/approval.js";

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
  const client = scriptedClient([
    toolCall("1", "come_to_player", { player: "Alice" }),
    { role: "assistant", content: "On my way, Alice!" },
  ]);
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

test("a student's risky action waits for the teacher", async () => {
  const gate = new ApprovalGate({ teacher: "Teacher" });
  const client = scriptedClient([
    toolCall("1", "dig_block", { block: "oak_log", count: 2 }),
    { role: "assistant", content: "Done." },
  ]);
  let dug = false;
  const asked = [];
  const agent = new Agent({ client, model: "m", gate, executors: { dig_block: () => ((dug = true), "Broke 2 oak_log.") } });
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
  const client = scriptedClient([
    toolCall("1", "place_block", { block: "dirt" }),
    { role: "assistant", content: "The teacher said no." },
  ]);
  let placed = false;
  const agent = new Agent({ client, model: "m", gate, executors: { place_block: () => ((placed = true), "ok") } });
  const pending = agent.handle("Bob", "place dirt");
  await new Promise((r) => setTimeout(r, 0));
  gate.handleChat("Teacher", "no");
  assert.equal(await pending, "The teacher said no.");
  assert.equal(placed, false);
  assert.match(client.calls[1].at(-1).content, /did not approve/);
});

test("the teacher's own risky requests run directly", () => {
  const gate = new ApprovalGate({ teacher: "Teacher" });
  assert.equal(gate.needsApproval("dig_block", "Teacher"), false);
  assert.equal(gate.needsApproval("dig_block", "Alice"), true);
  assert.equal(gate.needsApproval("look_around", "Alice"), false);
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
  assert.deepEqual(steps.map((s) => s.kind + ":" + (s.name ?? s.text)), [
    "think:First I look for trees.",
    "tool:look_around",
    "tool:dig_block",
  ]);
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
