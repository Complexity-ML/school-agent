// Fighting: when a blow lands, how fast each weapon recovers, and what to build to win.
import { Vec3 } from "vec3";

const EYES = 1.62;
const REACH = 3; // from the eyes to the nearest point of the body, as the server counts it
const RECOVER_MS = { sword: 650, axe: 1250, pickaxe: 850, shovel: 1000 }; // striking sooner does almost nothing
const BARE_HANDS_MS = 500;

export const recoverMs = (item) => RECOVER_MS[item?.name.split("_").at(-1)] ?? BARE_HANDS_MS;

// Can the bot hit it from here? Close enough, and not through a wall.
export function reaches(bot, foe) {
  const eyes = bot.entity.position.offset(0, EYES, 0);
  const half = (foe.width ?? 0.6) / 2;
  const height = foe.height ?? 1.95;
  const { x, y, z } = foe.position;
  const near = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const nearest = new Vec3(near(eyes.x, x - half, x + half), near(eyes.y, y, y + height), near(eyes.z, z - half, z + half));
  if (eyes.distanceTo(nearest) > REACH) return false;
  return [0.9, 0.5].some((part) => {
    const way = new Vec3(x, y + height * part, z).minus(eyes);
    const far = way.norm();
    return !bot.world?.raycast?.(eyes, way.scaled(1 / far), Math.max(0, far - half), (block) => block.boundingBox === "block");
  });
}

// What to build against these monsters. Walkers cannot touch a bot three blocks up, and it can hit them:
// a pillar. Arrows and climbers need cover all around. A creeper blows both up: run.
const WALKERS = new Set(["zombie", "husk", "drowned", "zombie_villager"]);
export const TOWER_BLOCKS = 4;
export const HUT_BLOCKS = 6;
export function tacticFor(foes, blocks) {
  if (!foes.length) return blocks >= HUT_BLOCKS ? "hut" : "none";
  if (foes.some((f) => f.name === "creeper")) return "run";
  if (foes.every((f) => WALKERS.has(f.name)) && blocks >= TOWER_BLOCKS) return "tower";
  return blocks >= HUT_BLOCKS ? "hut" : "run";
}

export const climbs = (foe) => foe.name.endsWith("spider");

// How high the pillar must be: three blocks above the ground around it, out of reach even of a zombie that jumps. 0: no room to go up.
export function towerHeight(blockAt, base) {
  const solid = (p) => blockAt(p)?.boundingBox === "block";
  let step = 0;
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if ((dx || dz) && solid(base.offset(dx, 0, dz))) step = 1;
  const height = 3 + step;
  for (let y = 1; y <= height + 1; y++) if (solid(base.offset(0, y, 0))) return 0;
  return height;
}
