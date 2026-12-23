import { test } from "node:test";
import assert from "node:assert/strict";
import { nextPlace } from "../src/bot/seek.js";

test("explores from the nearest place to the farthest, never twice, skipping what is out of reach", () => {
  const known = { reached: [], missed: [] };
  const base = { x: 10, z: 10 };
  const keys = [];
  for (let i = 0; i < 9; i++) {
    const place = nextPlace(base, known);
    keys.push(place.key);
    known[i % 2 ? "missed" : "reached"].push(place.key);
  }
  assert.equal(new Set(keys).size, 9);
  assert.ok(!keys.includes("0,0"), "the base is not a discovery");
  assert.ok(
    keys.slice(0, 4).every((k) => k.split(",").includes("0")),
    "straight neighbours first",
  );
  assert.equal(Math.max(...keys[8].split(",").map(Math.abs)), 2, "then one ring farther");
});
