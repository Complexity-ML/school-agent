// The combo wiki of School Agent: proven tactics, one per line, written with the bot's own moves and
// sensors, so that any of them can be armed as it is. Also the game's recipes.
import fs from "node:fs";

const FILE = new URL("../../../crates/school-agent-core/wiki/combos.jsonl", import.meta.url);

export const combos = fs
  .readFileSync(FILE, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));

// What the wiki says about a monster or an item. `registry`: the game's data, for the recipes.
export function lookUp(about, registry) {
  const word = String(about ?? "")
    .trim()
    .toLowerCase()
    .replace(/^minecraft:/, "")
    .replace(/\s+/g, "_");
  const topics = [...new Set(combos.flatMap((c) => [...c.against, ...c.needs]))].sort();
  if (!word) return `Ask about one of: ${topics.join(", ")}; or any item, for its recipe.`;
  const names = [word, word.replace(/s$/, "")];
  const found = combos.filter((c) => [...c.against, ...c.needs].some((t) => names.includes(t)));
  const lines = found.map((c) => JSON.stringify({ when: c.when, moves: c.moves, needs: c.needs, why: c.why.en }));
  const recipe = names.map((n) => recipeOf(n, registry)).find(Boolean);
  if (recipe) lines.push(recipe);
  return lines.length ? lines.join("\n") : `Nothing about "${word}". Topics: ${topics.join(", ")}.`;
}

function recipeOf(name, registry) {
  const item = registry?.itemsByName?.[name];
  const recipe = item && registry.recipes?.[item.id]?.[0];
  if (!recipe) return null;
  const counts = {};
  for (const id of (recipe.inShape ?? [recipe.ingredients]).flat()) if (id) counts[registry.items[id].name] = (counts[registry.items[id].name] ?? 0) + 1;
  return `Recipe of ${name} (makes ${recipe.result.count}): ${Object.entries(counts)
    .map(([n, c]) => `${c} ${n}`)
    .join(", ")}.`;
}
