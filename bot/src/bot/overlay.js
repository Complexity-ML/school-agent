// The sensors, drawn in the bot's cameras: the path walked on the current trip (yellow), a box on
// where it is going (cyan), its house (green) and the monsters it sees (red points). Read-only: the
// overlay never acts, it shows what the bot perceives so a student can follow and debug its moves.
import { ENEMY_RADIUS, hostilesNear } from "./survival.js";

export const TRAIL_LENGTH = 80;

// Shapes to draw for the current state, as prismarine-viewer primitives. `trail` is kept by the caller.
export function overlayShapes(bot, trail) {
  const shapes = [];
  if (trail.length > 1) shapes.push({ id: "trail", type: "line", points: trail, color: 0xffd400 });
  const goal = bot.lastTrip?.status === "moving" ? bot.lastTrip.target : null;
  if (goal) shapes.push({ id: "target", type: "boxgrid", start: goal, end: { x: goal.x + 1, y: goal.y + 1, z: goal.z + 1 }, color: "cyan" });
  const home = bot.home?.();
  if (home) {
    const { origin: o, width, depth, height = 2 } = home;
    shapes.push({ id: "home", type: "boxgrid", start: o, end: { x: o.x + width, y: o.y + height + 1, z: o.z + depth }, color: "lime" });
  }
  const enemies = bot.entity?.position ? hostilesNear(bot, ENEMY_RADIUS) : [];
  if (enemies.length)
    shapes.push({
      id: "enemies",
      type: "points",
      points: enemies.map((e) => ({ x: e.position.x, y: e.position.y + 1, z: e.position.z })),
      color: 0xff2020,
      size: 12,
    });
  return shapes;
}

// Adds the bot's position to the trail when it has moved at least half a block.
export function stepTrail(trail, position) {
  const p = { x: Math.round(position.x * 10) / 10, y: Math.round((position.y + 0.1) * 10) / 10, z: Math.round(position.z * 10) / 10 };
  const last = trail.at(-1);
  if (last && Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) < 0.5) return trail;
  return [...trail, p].slice(-TRAIL_LENGTH);
}

const DRAW = {
  line: (v, s) => v.drawLine(s.id, s.points, s.color),
  boxgrid: (v, s) => v.drawBoxGrid(s.id, s.start, s.end, s.color),
  points: (v, s) => v.drawPoints(s.id, s.points, s.color, s.size),
};

// Draws on every camera once a second, sending only what changed.
export function startOverlay(bot, viewers, intervalMs = 1000) {
  let trail = [];
  const sent = new Map();
  const timer = setInterval(() => {
    if (!bot.entity?.position) return;
    // The trail shows the trip in progress; it goes away once the bot has arrived.
    trail = bot.lastTrip?.status === "moving" ? stepTrail(trail, bot.entity.position) : [];
    const shapes = overlayShapes(bot, trail);
    const now = new Set(shapes.map((s) => s.id));
    for (const s of shapes) {
      const json = JSON.stringify(s);
      if (sent.get(s.id) === json) continue;
      sent.set(s.id, json);
      for (const v of viewers) DRAW[s.type](v, s);
    }
    for (const id of [...sent.keys()]) {
      if (now.has(id)) continue;
      sent.delete(id);
      for (const v of viewers) v.erase(id);
    }
  }, intervalMs);
  return () => clearInterval(timer);
}
