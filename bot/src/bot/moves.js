// Tidy moves, as a player makes them: on the ground, no pillar under the feet, no walk on treetops.
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { isA } from "./families.js";

const { goals } = pathfinderPkg;

const EYES = 1.6;
const ARM = 4.4; // from the eyes to the middle of a block; the server refuses from about 4.5
const UP = 5; // highest log within reach, counted from the ground

export const isTree = (name) => name?.endsWith("_leaves") || isA(name, "log");

// A diagonal past a solid corner: the server sees the bot rub against the block and puts it back at every
// step. It walked on the spot against a bamboo, whose real place in its cell the bot does not even know.
const cutsCorner = (movements, node, { x, z }) => [0, 1].some((y) => movements.getBlock(node, x, y, 0).physical || movements.getBlock(node, 0, y, z).physical);

export function tidyMoves(movements, registry) {
  movements.allow1by1towers = false; // only to build, see withTowers
  movements.allowParkour = false;
  movements.scafoldingBlocks = [registry.itemsByName.dirt.id]; // cobblestone is for tools
  const leaves = new Set(registry.blocksArray.filter((b) => b.name.endsWith("_leaves")).map((b) => b.id));
  const { getMoveForward, getMoveJumpUp, getMoveDiagonal } = movements;
  // Every step onto leaves costs 8 more: the bot can still come down from a tree, it no longer goes up.
  for (const [name, move] of Object.entries({ getMoveForward, getMoveJumpUp, getMoveDiagonal }))
    movements[name] = function (node, dir, neighbors) {
      if (name === "getMoveDiagonal" && cutsCorner(this, node, dir)) return;
      const from = neighbors.length;
      move.call(this, node, dir, neighbors);
      for (const next of neighbors.slice(from)) if (leaves.has(this.getBlock(next, 0, -1, 0).type)) next.cost += 8;
    };
}

// Building high needs a pillar under the feet, for the time of `work` only.
export async function withTowers(bot, work) {
  const movements = bot.pathfinder?.movements;
  if (!movements) return work();
  movements.allow1by1towers = true;
  try {
    return await work();
  } finally {
    movements.allow1by1towers = false;
  }
}

// Where to stand to break a block. GoalLookAtBlock measures from the feet to 1.6 *above* the block:
// for it a log 4 blocks up is out of reach, so the bot climbed. Measured here from the eyes.
export class GoalBreak extends goals.GoalLookAtBlock {
  constructor(pos, world, { dry = false } = {}) {
    super(pos, world, { reach: 8 });
    this.dry = dry;
  }

  isEnd(node) {
    if (this.dry && isLiquid(this.world.getBlock?.(new Vec3(node.x, node.y, node.z)))) return false;
    const away = Math.hypot(node.x - this.pos.x, node.y + EYES - (this.pos.y + 0.5), node.z - this.pos.z);
    return away <= ARM && super.isEnd(node);
  }
}

// Can the block be reached with dry feet? Afloat it breaks 5 times slower, head under water 25 times
// (https://minecraft.wiki/w/Breaking): such a tree comes last.
const isLiquid = (block) => /water|lava|kelp|seagrass|bubble_column/.test(block?.name ?? "");
export function fromDryLand(bot, pos) {
  return [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ].some(([x, z]) => {
    for (let down = 0; down <= UP; down++) {
      const feet = bot.blockAt(pos.offset(x, -down, z));
      if (!feet || isLiquid(feet)) return false;
      if (feet.boundingBox !== "block" && bot.blockAt(pos.offset(x, -down - 1, z))?.boundingBox === "block") return true;
    }
    return false;
  });
}

// A log the bot can cut with its feet on the ground (true for any other block).
export function fromTheGround(bot, pos) {
  if (!isTree(bot.blockAt(pos)?.name)) return true;
  for (let down = 1; down <= UP; down++) {
    const below = bot.blockAt(pos.offset(0, -down, 0));
    if (below?.boundingBox === "block" && !isTree(below.name)) return true;
  }
  return false;
}
