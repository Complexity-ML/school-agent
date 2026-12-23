import { test } from "node:test";
import assert from "node:assert/strict";
import { chatLine, makeChatter } from "../src/bot/chat.js";

test("a multi-line error becomes one short chat line", () => {
  const line = chatLine("Failed: AssertionError\n+ Item {\n+   count: 1,\n".repeat(20));
  assert.ok(!line.includes("\n"));
  assert.ok(line.length <= 200);
  assert.ok(line.startsWith("Failed: AssertionError + Item {"));
});

test("lines go out one at a time and a burst keeps only the latest", async () => {
  const sent = [];
  const say = makeChatter((line) => sent.push(line), { intervalMs: 10, keep: 2 });
  for (let i = 1; i <= 6; i++) say(`message ${i}`);
  assert.deepEqual(sent, ["message 1"]);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sent, ["message 1", "message 5", "message 6"]);
});
