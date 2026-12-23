// Health, hunger, air and the bag, shown on the bot's cameras: the page is served with them and
// follows them live.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inventoryCounts } from "./survival.js";

const PAGE = fileURLToPath(new URL("../../public/camera.html", import.meta.url));
const TEXTURES = join(dirname(createRequire(import.meta.url).resolve("prismarine-viewer/package.json")), "public");

// The game's own picture of an item, among those the camera already serves. Null: shown by its name.
const icons = new Map();
export function iconOf(name, version) {
  if (!icons.has(name)) {
    const tries = [`items/${name}`, `blocks/${name}`, `blocks/${name}_front`, `blocks/${name}_side`];
    icons.set(name, tries.map((t) => `textures/${version}/${t}.png`).find((t) => existsSync(join(TEXTURES, t))) ?? null);
  }
  return icons.get(name);
}

export const vitals = (bot) => ({
  health: Math.max(0, Math.round(bot.health ?? 20)),
  food: bot.food ?? 20,
  air: Math.max(0, Math.min(20, bot.oxygenLevel ?? 20)),
  held: bot.heldItem?.name ?? null,
  bag: [...(bot.inventory ? inventoryCounts(bot) : [])].map(([name, count]) => ({ name, count, icon: iconOf(name, bot.version) })),
});

// Routes added to a camera: its page, and the stream of what it shows.
export const vitalsRoutes = (bot) => (app) => {
  app.get("/", (_req, res) => res.sendFile(PAGE));
  app.get("/vitals", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" });
    res.flushHeaders();
    let last = "";
    const send = () => {
      const now = JSON.stringify(vitals(bot));
      if (now === last) return;
      last = now;
      res.write(`data: ${now}\n\n`);
      res.flush?.(); // the camera compresses its answers: without this the bars would wait
    };
    send();
    const timer = setInterval(send, 250);
    const stop = () => {
      clearInterval(timer);
      res.end();
    };
    bot.once("end", stop);
    req.on("close", () => {
      clearInterval(timer);
      bot.removeListener("end", stop);
    });
  });
};
