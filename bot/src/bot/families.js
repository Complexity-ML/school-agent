// Generic names: "log", "planks" or "door" stand for any wood, so the same cards work in an oak
// forest or a snowy spruce taiga. An exact name (oak_log) still means that wood only.
// An ore is the same one in stone and, deeper, in deepslate.
const ORES = ["coal", "iron", "copper", "gold", "diamond", "emerald", "lapis", "redstone"];
const FAMILIES = {
  ...Object.fromEntries(ORES.map((ore) => [`${ore}_ore`, new RegExp(`^(deepslate_)?${ore}_ore$`)])),
  log: /^(?!stripped_)\w+_log$|^(crimson|warped)_stem$/,
  planks: /_planks$/,
  door: /^(?!iron_|\w*copper_)\w+_door$/,
  meat: /^(cooked_)?(beef|porkchop|mutton|chicken|rabbit)$/,
  raw_meat: /^(beef|porkchop|mutton|chicken|rabbit)$/,
  cooked_meat: /^cooked_(beef|porkchop|mutton|chicken|rabbit)$/,
};

export const isFamily = (name) => Object.hasOwn(FAMILIES, name);

// Is this block or item the one asked for?
export const isA = (name, wanted) => (isFamily(wanted) ? FAMILIES[wanted].test(name ?? "") : name === wanted);

export const familyOf = (name) => Object.keys(FAMILIES).find((f) => FAMILIES[f].test(name));

// Exact names for a wanted one, among a registry's names (blocksByName, itemsByName).
export const variants = (byName, wanted) => (isFamily(wanted) ? Object.keys(byName).filter((n) => isA(n, wanted)) : byName[wanted] ? [wanted] : []);

// Totals per family, for the rules: input.inventory.log < 8 counts every wood.
export function familyTotals(counts) {
  const totals = {};
  for (const [name, n] of counts) for (const family of Object.keys(FAMILIES)) if (isA(name, family)) totals[family] = (totals[family] ?? 0) + n;
  return totals;
}
