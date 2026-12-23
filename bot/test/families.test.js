import { test } from "node:test";
import assert from "node:assert/strict";
import minecraftData from "minecraft-data";
import { familyTotals, isA, variants } from "../src/bot/families.js";

const { blocksByName, itemsByName } = minecraftData("1.21.4");

test("log means any wood, an exact name only that one", () => {
  assert.ok(isA("spruce_log", "log") && isA("oak_log", "log") && isA("warped_stem", "log"));
  assert.ok(!isA("stripped_oak_log", "log") && !isA("mushroom_stem", "log") && !isA(undefined, "log"));
  assert.ok(isA("oak_log", "oak_log") && !isA("spruce_log", "oak_log"));
});

test("planks and door only list what the game has, without metal doors", () => {
  assert.ok(variants(blocksByName, "planks").includes("spruce_planks"));
  const doors = variants(itemsByName, "door");
  assert.ok(doors.includes("spruce_door") && !doors.some((d) => d.includes("iron") || d.includes("copper")));
  assert.deepEqual(variants(blocksByName, "stone"), ["stone"]);
  assert.deepEqual(variants(blocksByName, "nothing"), []);
});

test("the rules see the total of every wood", () => {
  const counts = new Map([
    ["spruce_log", 3],
    ["oak_log", 2],
    ["birch_planks", 4],
    ["stone", 9],
  ]);
  assert.deepEqual(familyTotals(counts), { log: 5, planks: 4 });
});
