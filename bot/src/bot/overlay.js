// The sensors, drawn in the bot's cameras: a box on where it is going (cyan), its house (green)
// and the monsters it sees (red points). Read-only: the overlay never acts, it shows what the bot
// perceives so a student can follow and debug its moves.
import { ENEMY_RADIUS, hostilesNear } from "./survival.js";

// Shapes to draw for the current state, as prismarine-viewer primitives.
export function overlayShapes(bot) {
  const shapes = [];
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

const DRAW = {
  boxgrid: (v, s) => v.drawBoxGrid(s.id, s.start, s.end, s.color),
  points: (v, s) => v.drawPoints(s.id, s.points, s.color, s.size),
};

// Draws on every camera once a second, sending only what changed.
export function startOverlay(bot, viewers, intervalMs = 1000) {
  const sent = new Map();
  const timer = setInterval(() => {
    if (!bot.entity?.position) return;
    const shapes = overlayShapes(bot);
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
