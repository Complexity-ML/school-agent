// Building plans, written as text layers that a student can type and a model can write:
//
//   legend: P=planks G=glass .=air
//   layer 1:
//   PPPPP
//   P...P
//   PPPPP
//   layer 2:
//   PPGPP
//   ...
//
// Layer 1 is the ground layer. In a layer, each line goes one block further away
// (z) and each character one block to the right (x). "." or space is air.

export const PLAN_FORMAT = `legend: P=planks G=glass .=air
layer 1:
PPP
P.P
PPP
layer 2:
PGP
P.P
PPP`;

export const LIMITS = { size: 32, blocks: 2000 };

export function parsePlan(text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("The plan is empty.");
  const legend = { ".": "air", " ": "air" };
  const layers = [];
  let current = null;
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) continue;
    const legendLine = line.match(/^\s*legend\s*:\s*(.+)$/i);
    if (legendLine) {
      for (const pair of legendLine[1].matchAll(/(\S)\s*[=:]\s*([a-z0-9_:]+)/gi)) legend[pair[1]] = pair[2].toLowerCase().replace(/^minecraft:/, "");
      continue;
    }
    const keyLine = line.match(/^\s*(\S)\s*[=:]\s*([a-z0-9_:]+)\s*$/i);
    if (keyLine && !current) {
      legend[keyLine[1]] = keyLine[2].toLowerCase().replace(/^minecraft:/, "");
      continue;
    }
    if (/^\s*layer\b/i.test(line)) {
      current = [];
      layers.push(current);
      continue;
    }
    if (!current) throw new Error(`Line "${line.trim()}" comes before "layer 1:".`);
    current.push(line);
  }
  if (!layers.length) throw new Error('The plan has no "layer 1:".');
  if (layers.length > LIMITS.size) throw new Error(`The plan is too tall (max ${LIMITS.size} layers).`);

  const blocks = [];
  layers.forEach((rows, y) => {
    if (rows.length > LIMITS.size) throw new Error(`Layer ${y + 1} is too deep (max ${LIMITS.size} lines).`);
    rows.forEach((row, z) => {
      if (row.length > LIMITS.size) throw new Error(`Layer ${y + 1} is too wide (max ${LIMITS.size} characters).`);
      [...row].forEach((ch, x) => {
        const block = legend[ch];
        if (!block) throw new Error(`"${ch}" in layer ${y + 1} is not in the legend.`);
        if (block !== "air") blocks.push({ x, y, z, block });
      });
    });
  });
  if (!blocks.length) throw new Error("The plan has no blocks.");
  if (blocks.length > LIMITS.blocks) throw new Error(`The plan has too many blocks (max ${LIMITS.blocks}).`);
  return { blocks, size: size(blocks), materials: materials(blocks) };
}

function size(blocks) {
  const max = (k) => Math.max(...blocks.map((b) => b[k])) + 1;
  return { x: max("x"), y: max("y"), z: max("z") };
}

export function materials(blocks) {
  const count = {};
  for (const b of blocks) count[b.block] = (count[b.block] ?? 0) + 1;
  return count;
}

// Build order: bottom layer first, then from the far side towards the builder, so
// that every block has something to lean on and the bot never walls itself in.
export function buildOrder(blocks) {
  return [...blocks].sort((a, b) => a.y - b.y || b.z - a.z || a.x - b.x);
}

// The bot's house: walls `height` blocks high around a width x depth footprint, a door in the
// middle of the front wall, a flat roof on top. `clear` lists the cells that must be air: the
// inside and the door. Growing the house is building a bigger one from the same corner: the
// old walls now inside get cleared, the old roof becomes part of the new one.
export const HOME_LIMITS = { width: [3, 15], depth: [3, 15], height: [2, 6] };

export function homePlan({ width = 5, depth = 5, height = 2, material = "planks" } = {}) {
  const fit = (v, [lo, hi], name) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`The house ${name} must be between ${lo} and ${hi}.`);
    return n;
  };
  const w = fit(width, HOME_LIMITS.width, "width");
  const d = fit(depth, HOME_LIMITS.depth, "depth");
  const h = fit(height, HOME_LIMITS.height, "height");
  const door = Math.floor(w / 2);
  const blocks = [];
  const clear = [];
  for (let y = 0; y <= h; y++) {
    for (let z = 0; z < d; z++) {
      for (let x = 0; x < w; x++) {
        const wall = x === 0 || z === 0 || x === w - 1 || z === d - 1;
        const isDoor = z === 0 && x === door && y < 2;
        if (y === h || (wall && !isDoor)) blocks.push({ x, y, z, block: material });
        else clear.push({ x, y, z });
      }
    }
  }
  // The floor takes the place of the ground, inside and in the doorway.
  const floor = clear.filter((c) => c.y === 0).map(({ x, z }) => ({ x, y: -1, z, block: material }));
  // Nothing on the roof: two layers above it are cleared (a hillside, leftovers of an older build).
  for (let y = h + 1; y <= h + 2; y++) for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) clear.push({ x, y, z });
  return { blocks, clear, floor, door: { x: door, y: 0, z: 0 }, size: { x: w, y: h + 1, z: d }, materials: materials(blocks) };
}
