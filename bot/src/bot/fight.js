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
  return eyes.distanceTo(nearest) <= REACH && inSight(bot, foe, [0.9, 0.5, 0.1]);
}

// Nothing solid between its eyes and one of these parts of the monster (1: the top of its head).
export function inSight(bot, foe, parts = [0.9, 0.5]) {
  const eyes = bot.entity.position.offset(0, EYES, 0);
  const { x, y, z } = foe.position;
  return parts.some((part) => {
    const way = new Vec3(x, y + (foe.height ?? 1.95) * part, z).minus(eyes);
    const far = way.norm();
    return !bot.world?.raycast?.(eyes, way.scaled(1 / far), Math.max(0, far - (foe.width ?? 0.6) / 2), (block) => block.boundingBox === "block");
  });
}

// Where to point a fully drawn bow to hit `target` from `eyes`: an arrow leaves at 3 blocks a tick, slows
// down by 1 % and falls a little more at each one. `ticks` is its flight. Null: too far.
const ARROW = { speed: 3, drag: 0.99, fall: 0.05, ticks: 60 };
export function aim(eyes, target) {
  const [dx, dy, dz] = [target.x - eyes.x, target.y - eyes.y, target.z - eyes.z];
  const flat = Math.hypot(dx, dz);
  const at = (pitch) => {
    let [far, high, out, up] = [0, 0, ARROW.speed * Math.cos(pitch), ARROW.speed * Math.sin(pitch)];
    for (let ticks = 1; ticks <= ARROW.ticks; ticks++) {
      if (far + out >= flat) return { high: high + (up * (flat - far)) / out, ticks };
      far += out;
      high += up;
      out *= ARROW.drag;
      up = up * ARROW.drag - ARROW.fall;
    }
    return null;
  };
  // Higher and higher, half a degree at a time: the first arc that reaches it is the flattest.
  for (let pitch = Math.atan2(dy, flat); pitch < Math.PI / 4; pitch += Math.PI / 720) {
    const hit = at(pitch);
    if (hit && hit.high >= dy) return { yaw: Math.atan2(-dx, -dz), pitch, ticks: hit.ticks };
  }
  return null;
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
