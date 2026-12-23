// Where the bot's house stands and how big it is, kept on disk so that a restart does not
// make the bot start a second house elsewhere. `built` is the size last finished,
// null while it is being enlarged; `size` is the size it is being enlarged to.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { HOME_LIMITS } from "./plans.js";

export class HomeStore {
  constructor(file) {
    this.file = file;
    this.home = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  }

  get() {
    return this.home;
  }

  set(home) {
    this.home = home;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(home, null, 2));
  }
}

// What the bot can put in its house. Counted inside it, so a rule like `input.home.torch < 2` holds.
export const DECOR = ["torch", "chest", "crafting_table", "furnace"];

// Cells along the inner walls, except in line with the door: the way in and the middle stay free.
export function decorSpots({ origin, built: { width, depth } }) {
  const door = Math.floor(width / 2);
  const spots = [];
  for (let z = depth - 2; z >= 1; z--)
    for (let x = 1; x < width - 1; x++) {
      const alongWall = x === 1 || x === width - 2 || z === depth - 2;
      if (alongWall && x !== door) spots.push({ x: origin.x + x, y: origin.y, z: origin.z + z });
    }
  return spots;
}

// The size the house needs to hold `count` pieces: two blocks wider and deeper at a time, from the
// same corner. Null when even the biggest house allowed is too small.
export function sizeFor(built, count) {
  for (let grow = 0; ; grow += 2) {
    const size = { ...built, width: built.width + grow, depth: built.depth + grow };
    if (size.width > HOME_LIMITS.width[1] || size.depth > HOME_LIMITS.depth[1]) return null;
    if (decorSpots({ origin: { x: 0, y: 0, z: 0 }, built: size }).length >= count) return size;
  }
}

// How many of each decoration stand in the house. Too far to see it: as last counted.
export function countDecor(home, nameAt) {
  const none = Object.fromEntries(DECOR.map((d) => [d, 0]));
  if (!home?.built) return none;
  const names = decorSpots(home).map(nameAt);
  if (names.some((n) => n === undefined)) return { ...none, ...home.decor };
  return Object.fromEntries(DECOR.map((d) => [d, names.filter((n) => n === d).length]));
}

// What the cards see: 0 until a house is finished, so a rule like `input.home.width < 5` holds.
export function homeState(home) {
  const built = home?.built;
  return { width: built?.width ?? 0, depth: built?.depth ?? 0, height: built?.height ?? 0 };
}

// Where the house stands, finished or not: a house being built or enlarged is protected as well.
export function siteOf(saved) {
  const size = saved?.built ?? saved?.size;
  return saved?.origin && size ? { origin: saved.origin, width: size.width, depth: size.depth, height: size.height } : null;
}

// No hole is ever started in the house, around it or right under it.
export const onSite = (site, p) => Boolean(site) && inHomeShell({ ...site, height: site.height + 1 }, { ...p, y: site.origin.y - 1 });

// True for a block of the house itself (foundation, walls, roof) or of the ground around it: the
// pathfinder must never dig one, so the only way in is the door, with no pit in front of it.
const YARD = 2;
export function inHomeShell(home, p) {
  if (!home) return false;
  const { origin, width, depth, height } = home;
  const within = (margin) => p.x >= origin.x - margin && p.x < origin.x + width + margin && p.z >= origin.z - margin && p.z < origin.z + depth + margin;
  return (within(0) && p.y >= origin.y - 1 && p.y <= origin.y + height) || (within(YARD) && p.y < origin.y && p.y >= origin.y - YARD);
}
