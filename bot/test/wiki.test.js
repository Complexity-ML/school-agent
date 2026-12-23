import test from "node:test";
import assert from "node:assert/strict";
import minecraftData from "minecraft-data";
import { combos, lookUp } from "../src/agent/wiki.js";
import { parseMoves, parseWhen } from "../src/bot/strategy.js";
import { SENSORS } from "../src/bot/survival.js";

test("every combo of the wiki can be played: only moves and sensors the bot has", () => {
  assert.ok(combos.length > 20);
  for (const c of combos) {
    assert.doesNotThrow(() => parseWhen(c.when, SENSORS), c.id);
    assert.doesNotThrow(() => parseMoves(c.moves), c.id);
    for (const text of [c.label.fr, c.label.en, c.why.fr, c.why.en, c.source]) assert.ok(text, c.id);
    // What a move uses is announced: the agent must not pick a bow it does not have.
    if (/shoot/.test(c.moves)) assert.ok(c.needs.includes("bow") && /arrows/.test(c.when), c.id);
    if (/shield/.test(c.moves)) assert.ok(c.needs.includes("shield") && /hasShield == true/.test(c.when), c.id);
  }
  assert.equal(new Set(combos.map((c) => c.id)).size, combos.length);
});

test("looking up a monster gives combos to arm, an item its recipe", () => {
  const registry = minecraftData("1.21.4");
  assert.match(lookUp("Skeletons", registry), /"moves":"shield 6, fight 20"/);
  assert.match(lookUp("bow", registry), /Recipe of bow \(makes 1\): 3 stick, 3 string/);
  assert.match(lookUp("dragon", registry), /Nothing about "dragon"/);
  assert.match(lookUp("", registry), /creeper/);
});
