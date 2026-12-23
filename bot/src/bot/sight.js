// Fair play: the bot knows an ore only once it has seen it, in a straight line from its eyes, as a player
// would. The game sends it every block around, buried ones too: reading them would be an x-ray.
import { variants } from "./families.js";

const SIGHT = 32;
const EYES = 1.62;
const LOOK_MS = 1000;
const FACES = [
  [0, 1, 0],
  [0, -1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
];

export const isOre = (name) => /_ore$/.test(name ?? "");
const oreIds = (bot) => bot.registry.blocksArray.filter((b) => isOre(b.name)).map((b) => b.id);
const isOpen = (block) => Boolean(block) && block.boundingBox !== "block";

export const exposed = (blockAt, p) => FACES.some(([x, y, z]) => isOpen(blockAt(p.offset(x, y, z))));

// Is one of its faces in plain view?
export function sees(bot, p) {
  const eyes = bot.entity.position.offset(0, EYES, 0);
  return FACES.some(([x, y, z]) => {
    const face = p.offset(0.5 + x * 0.49, 0.5 + y * 0.49, 0.5 + z * 0.49);
    const way = face.minus(eyes);
    const turned = way.x * x + way.y * y + way.z * z < 0; // this side faces the bot
    if (!turned || !isOpen(bot.blockAt(p.offset(x, y, z)))) return false;
    const far = way.norm();
    const hit = bot.world.raycast(eyes, way.scaled(1 / far), far + 0.5, (block, iter) => Boolean(iter.intersect(block.shapes, block.position)));
    return Boolean(hit) && hit.position.equals(p);
  });
}

// Remembers what is in view now, forgets what is gone.
export function lookAround(bot) {
  if (!bot.entity?.position) return;
  const seen = (bot.seenOres ??= new Map());
  for (const [key, { at, name }] of seen) {
    const block = bot.blockAt(at);
    if (block && block.name !== name) seen.delete(key);
  }
  const inReach = bot.findBlocks({ matching: oreIds(bot), useExtraInfo: (b) => exposed((p) => bot.blockAt(p), b.position), maxDistance: SIGHT, count: 64 });
  for (const at of inReach) if (!seen.has(at.toString()) && sees(bot, at)) seen.set(at.toString(), { at, name: bot.blockAt(at).name });
}

export function startSight(bot) {
  const timer = setInterval(() => lookAround(bot), LOOK_MS);
  return () => clearInterval(timer);
}

// Same as bot.findBlocks, except that an ore must have been seen.
export function findKnown(bot, { matching, maxDistance, count = 256 }) {
  const ores = bot.registry && matching.filter((id) => isOre(bot.registry.blocks[id]?.name));
  if (!ores?.length) return bot.findBlocks({ matching, maxDistance, count });
  lookAround(bot);
  const names = new Set(ores.map((id) => bot.registry.blocks[id].name));
  const away = (p) => p.distanceTo(bot.entity.position);
  return [...bot.seenOres.values()]
    .filter(({ at, name }) => names.has(name) && away(at) <= maxDistance)
    .map(({ at }) => at)
    .sort((a, b) => away(a) - away(b))
    .slice(0, count);
}

// What the server guarantees, read from what it really sends: survival mode, no operator rights, and
// buried ores kept secret (Paper's anti-xray).
export function watchFairPlay(bot) {
  let operator = false;
  bot._client.on("entity_status", ({ entityId, entityStatus }) => {
    if (entityId === bot.entity?.id && entityStatus >= 24 && entityStatus <= 28) operator = entityStatus > 24;
  });
  return () => {
    const buried = bot
      .findBlocks({ matching: oreIds(bot), maxDistance: SIGHT, count: 64 })
      .some((p) => FACES.every(([x, y, z]) => bot.blockAt(p.offset(x, y, z))?.boundingBox === "block"));
    return { survival: bot.game?.gameMode === "survival", operator, buriedOresHidden: !buried };
  };
}

export const oreVariants = (bot, name) => variants(bot.registry.blocksByName, name).map((n) => bot.registry.blocksByName[n].id);
