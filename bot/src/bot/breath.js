// Breathing. The path finder swims while it moves but lets the bot sink as soon as it stops, so a bot
// that paused in a flooded cave drowned there. This brings it back to the air and keeps it afloat.
const HEAD = 1.6; // eyes above the feet
const SEARCH = 4000; // cells explored to find air
const LUNGS_FULL = 16; // out of 20: enough air to swim on
const LAST_BREATHS = 9; // from here on, air comes before any work
const LIMIT_MS = 25000;

const WATER = new Set(["water", "bubble_column", "seagrass", "tall_seagrass", "kelp", "kelp_plant"]);
const isWater = (block) => WATER.has(block?.name);
const isOpen = (block) => block && !isWater(block) && block.name !== "lava" && block.boundingBox === "empty";

export const headUnderWater = (bot) => Boolean(bot.entity?.position && isWater(bot.blockAt(bot.entity.position.offset(0, HEAD, 0))));

// The swim from `start` to the nearest water cell with air above it, cell by cell. Null: no air in reach.
export function wayToAir(blockAt, start) {
  const from = new Map([[start.toString(), null]]);
  const queue = [start];
  for (let i = 0; i < queue.length && i < SEARCH; i++) {
    const cell = queue[i];
    if (isOpen(blockAt(cell.offset(0, 1, 0)))) {
      const way = [];
      for (let c = cell; c; c = from.get(c.toString())) way.unshift(c);
      return way;
    }
    for (const [dx, dy, dz] of [
      [0, 1, 0],
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
      [0, -1, 0],
    ]) {
      const next = cell.offset(dx, dy, dz);
      if (from.has(next.toString()) || !isWater(blockAt(next))) continue;
      from.set(next.toString(), cell);
      queue.push(next);
    }
  }
  return null;
}

// Swims up to the air and catches its breath. One swim at a time, whoever asks. True once it breathes.
export function surface(bot) {
  if (!headUnderWater(bot) && (bot.oxygenLevel ?? 20) >= LUNGS_FULL) return Promise.resolve(true);
  bot.surfacing ??= swimUp(bot).finally(() => (bot.surfacing = null));
  return bot.surfacing;
}

// How far the body is from the middle of the column of `cell`. Straight up too: with a shoulder under the
// edge of a tunnel, the bot pushed against the rock for minutes at the bottom of an open lake.
const SLACK = 0.18; // the body is 0.6 wide: it no longer touches the next column
export const offCenter = (at, cell) => Math.hypot(cell.x + 0.5 - at.x, cell.z + 0.5 - at.z);

async function swimUp(bot) {
  const started = Date.now();
  bot.pathfinder?.setGoal(null);
  try {
    while (Date.now() - started < LIMIT_MS) {
      const under = headUnderWater(bot);
      if (!under && (bot.oxygenLevel ?? 20) >= LUNGS_FULL) return true;
      if (under) {
        const head = bot.entity.position.offset(0, HEAD, 0).floored();
        const way = wayToAir((p) => bot.blockAt(p), head);
        if (!way) return false; // closed in: swimming will not do, a strategy may dig its way out
        const next = way[1] ?? head.offset(0, 1, 0);
        const aside = offCenter(bot.entity.position, next) > SLACK;
        if (aside) await bot.lookAt(next.offset(0.5, 0.5, 0.5), true);
        bot.setControlState("forward", aside);
        bot.setControlState("jump", next.y >= head.y);
        bot.setControlState("sneak", next.y < head.y);
      } else {
        bot.setControlState("forward", false);
        bot.setControlState("jump", Boolean(bot.entity.isInWater));
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  } finally {
    for (const key of ["forward", "jump", "sneak"]) bot.setControlState(key, false);
  }
}

// Must the bot leave what it is doing to breathe? Digging under water takes up to 25 times longer: a
// single block was enough to drown it.
export const mustBreathe = (bot) => headUnderWater(bot) && (bot.oxygenLevel ?? 20) <= LAST_BREATHS;

// The ceiling of the water the bot is in: the first solid block straight above its head. Null: it is
// further than its arm could ever reach.
export function ceiling(blockAt, head, reach = 8) {
  for (let up = 1; up <= reach; up++) {
    const block = blockAt(head.offset(0, up, 0));
    if (block?.boundingBox === "block") return block;
  }
  return null;
}

// Between two moves: comes up when the head goes under, and treads water instead of sinking.
export function startBreathing(bot) {
  let floating = false;
  const timer = setInterval(() => {
    if (!bot.entity || bot.surfacing || bot.diggingOut) return;
    if (mustBreathe(bot)) {
      if (bot.targetDigBlock) bot.stopDigging();
      return void surface(bot).catch(() => {});
    }
    const still = !bot.pathfinder?.goal && !bot.targetDigBlock;
    if (still && headUnderWater(bot)) return void surface(bot).catch(() => {});
    const float = Boolean((still || bot.afloat) && bot.entity.isInWater);
    if (float || floating) bot.setControlState("jump", float);
    floating = float;
  }, 250);
  return () => clearInterval(timer);
}

// Deep water costs much more than walking round it: the bot still swims across the top.
export function avoidDeepWater(movements) {
  movements.exclusionAreasStep.push((block) => (block.liquid && movements.getBlock(block.position, 0, 1, 0).liquid ? 30 : 0));
}
