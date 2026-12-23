// Entry point: the Minecraft bot, the agent, the hub, the teacher panel and the MCP server.
import mineflayer from "mineflayer";
import pathfinderPkg from "mineflayer-pathfinder";
import { mineflayer as startViewer } from "prismarine-viewer";
import { fileURLToPath } from "node:url";
import { Agent } from "./agent/agent.js";
import { ConfigStore } from "./agent/config.js";
import { startHealth } from "./classroom/health.js";
import { Hub } from "./classroom/hub.js";
import { startPanel } from "./classroom/panel.js";
import { makeClientFactory } from "./agent/providers.js";
import { botState, closeStrayWindows, fixOreSpeeds, neverDigWater, serverReady, startReflexes, startWatch, steadyTool } from "./bot/survival.js";
import { Strategies } from "./bot/strategy.js";
import { SENSORS } from "./bot/survival.js";
import { makeExecutors } from "./bot/tools.js";
import { makeChatter } from "./bot/chat.js";
import { Vec3 } from "vec3";
import { avoidDeepWater, startBreathing } from "./bot/breath.js";
import { followCamera } from "./bot/camera.js";
import { startSight, watchFairPlay } from "./bot/sight.js";
import { watchHand } from "./bot/hand.js";
import { vitalsRoutes } from "./bot/vitals.js";
import { HomeStore, countDecor, homeState, inHomeShell, siteOf } from "./bot/home.js";
import { closeDoorsBehind, walkThroughDoors } from "./bot/doors.js";
import { tidyMoves } from "./bot/moves.js";
import { startOverlay } from "./bot/overlay.js";

const { pathfinder, Movements } = pathfinderPkg;
const env = process.env;

const teacher = env.TEACHER || "Teacher";
const prefix = (env.CALL_PREFIX ?? "agent").toLowerCase();
const viewerPort = Number(env.VIEWER_PORT ?? 3007); // first-person camera
const thirdPersonPort = Number(env.VIEWER_THIRD_PERSON_PORT ?? 3008); // camera behind the bot
const panelPort = Number(env.PANEL_PORT ?? 3000);

// Where the house stands survives a restart (gitignored, like the agent file).
const homes = new HomeStore(env.HOME_FILE ?? fileURLToPath(new URL("../agents/home.json", import.meta.url)));
const store = new ConfigStore(env.AGENT_FILE ?? fileURLToPath(new URL("../agents/current.json", import.meta.url)));
const getClient = makeClientFactory(env);

// Sent by School Agent; kept through a reconnection.
const strategies = new Strategies(SENSORS);

const RECONNECT_MS = Number(env.RECONNECT_MS ?? 5000);
let bot = null; // the current connection; replaced after each reconnect

const say = makeChatter((line) => bot?.entity && bot.chat(line));

const hub = new Hub({
  store,
  env,
  chat: say,
  log: (error) => console.error(error),
});
const stopMoving = () => {
  hub.stopRequested = true;
  setTimeout(() => (hub.stopRequested = false), 1500);
  bot?.pathfinder?.setGoal(null);
  bot?.stopDigging?.();
};

startPanel({ port: panelPort, viewerPort, thirdPersonPort, hub, teacher, stopMoving });
console.log(`School Agent panel: http://localhost:${panelPort}`);
console.log(`MCP server (closed, School Agent only): http://localhost:${panelPort}/mcp`);
if (!getClient(store.get().provider)) {
  console.warn(`The "${store.get().provider}" provider has no key yet: only !commands work (e.g. !look_around).`);
}

// Connects to Minecraft. When the connection ends (server restart, kick, network),
// everything tied to it is released and the bot connects again.
function connect() {
  const current = mineflayer.createBot({
    host: env.MC_HOST ?? "localhost",
    port: Number(env.MC_PORT ?? 25565),
    username: env.MC_USERNAME ?? "SchoolAgent",
    auth: env.MC_AUTH ?? "offline",
  });
  bot = current;
  current.loadPlugin(pathfinder);
  const release = []; // what to stop when this connection ends

  const fairPlay = watchFairPlay(current); // from the start: the rights come with the login

  current.once("spawn", () => {
    const bot = current;
    // The house as the sensors see it (atHome), once it is finished.
    bot.home = () => {
      const h = homes.get();
      return h?.built ? { origin: h.origin, width: h.built.width, depth: h.built.depth, height: h.built.height } : null;
    };
    bot.hasHomeFurnace = () => Boolean(homes.get()?.decor?.furnace);
    bot.site = () => siteOf(homes.get());
    // Where it saw what it needs while exploring.
    bot.finds = {
      get: (name) => homes.get()?.finds?.[name],
      forget: (name) => homes.set({ ...homes.get(), finds: { ...homes.get()?.finds, [name]: undefined } }),
    };
    bot.strategies = strategies;
    fixOreSpeeds(bot.registry);
    neverDigWater(bot);
    const movements = new Movements(bot);
    // Doors are walked through, never dug: digging one would wreck the house's door.
    movements.canOpenDoors = true;
    bot.pathfinder.bestHarvestTool = (block) => steadyTool(bot, block);
    walkThroughDoors(movements);
    tidyMoves(movements, bot.registry);
    avoidDeepWater(movements);
    release.push(startBreathing(bot));
    release.push(startSight(bot));
    release.push(closeDoorsBehind(bot));
    closeStrayWindows(bot);
    for (const b of bot.registry.blocksArray) if (b.name.endsWith("_door")) movements.blocksCantBreak.add(b.id);
    // The house is never dug through either (it went in by the roof): it must use the door.
    movements.exclusionAreasBreak.push((block) => (inHomeShell(bot.site(), block.position) ? 100 : 0));
    bot.pathfinder.setMovements(movements);
    const viewers = [];
    const hand = watchHand(bot);
    for (const [port, options] of [
      [viewerPort, { firstPerson: true }],
      [thirdPersonPort, { follow: followCamera(bot) }],
    ]) {
      if (!port) continue;
      startViewer(bot, { port, routes: vitalsRoutes(bot), hand, ...options });
      viewers.push(bot.viewer); // each viewer replaces bot.viewer: keep each one
      release.push(bot.viewer.close);
    }
    release.push(startOverlay(bot, viewers));
    const executors = makeExecutors(bot, {
      onProgress: (p) => hub.setProgress(p),
      shouldStop: () => Boolean(hub.run?.controller.signal.aborted) || hub.stopRequested,
      home: homes,
      strategies,
    });
    startReflexes(bot, { getConfig: () => store.get(), report: (text) => hub.reflex(text) });
    const agent = new Agent({
      getConfig: () => store.get(),
      getClient,
      executors,
      log: (line) => console.log(`  ${line}`),
    });
    release.push(startWatch(bot, { agent, play: executors.take_shelter, report: (text) => hub.reflex(text) }));
    hub.attach(agent, executors, {
      ping: () => serverReady(bot),
      enterZone: (zone) => (strategies.zone = zone),
      state: () => ({
        ...botState(bot),
        fairPlay: fairPlay(),
        strategies: strategies.state(),
        explored: homes.get()?.explored?.reached.length ?? 0,
        home: { ...homeState(homes.get()), ...countDecor(homes.get(), (p) => bot.blockAt(new Vec3(p.x, p.y, p.z))?.name) },
      }),
    });
    const health = startHealth({ bot, env, getConfig: () => store.get(), viewerPort, panelPort, onUpdate: (h) => hub.setHealth(h) });
    release.push(health.stop);
    console.log(`Connected as ${bot.username}.`);
    bot.chat(`Hi, I'm ${store.get().name}! Start a message with "${prefix}" and tell me what to do.`);

    bot.on("chat", (username, text) => {
      if (username === bot.username) return;
      if (text.startsWith("!")) return hub.submit(username, text, { source: "chat" });
      const match = text.match(new RegExp(`^${prefix}[,:]?\\s+(.+)`, "i"));
      if (!match) return;
      const goal = match[1].match(/^goal[,:]?\s+(.+)/i); // "agent goal: build a shelter" starts autonomous mode
      hub.submit(username, goal ? goal[1] : match[1], { mode: goal ? "auto" : "ask", source: "chat" });
    });
  });

  current.on("kicked", (reason) => console.error("Kicked:", reason));
  current.on("error", (error) => console.error(error.message ?? error));
  current.once("end", (reason) => {
    for (const stop of release) stop();
    hub.detach();
    console.warn(`Disconnected (${reason}). Reconnecting in ${RECONNECT_MS / 1000} s.`);
    setTimeout(connect, RECONNECT_MS);
  });
}

connect();
