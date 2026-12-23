// Entry point: connects the bot to a Minecraft server and the model on Nebius Token Factory,
// and serves the teacher panel (bot camera + command bar).
import mineflayer from "mineflayer";
import pathfinderPkg from "mineflayer-pathfinder";
import { mineflayer as startViewer } from "prismarine-viewer";
import OpenAI from "openai";
import { Agent } from "./agent.js";
import { ApprovalGate } from "./approval.js";
import { startPanel } from "./panel.js";
import { makeExecutors } from "./tools.js";

const { pathfinder, Movements } = pathfinderPkg;
const env = process.env;

// Without a key the bot still runs in manual mode: "!tool_name {json args}".
const client = env.NEBIUS_API_KEY
  ? new OpenAI({ baseURL: env.NEBIUS_BASE_URL ?? "https://api.tokenfactory.nebius.com/v1/", apiKey: env.NEBIUS_API_KEY })
  : null;
if (!client) console.warn('NEBIUS_API_KEY is not set: manual mode only (!look_around, !come_to_player {"player":"Steve"}).');

const bot = mineflayer.createBot({
  host: env.MC_HOST ?? "localhost",
  port: Number(env.MC_PORT ?? 25565),
  username: env.MC_USERNAME ?? "SchoolAgent",
  auth: env.MC_AUTH ?? "offline",
});
bot.loadPlugin(pathfinder);

const teacher = env.TEACHER || "Teacher";
const gate = new ApprovalGate({ teacher: env.TEACHER });
const prefix = (env.CALL_PREFIX ?? "agent").toLowerCase();
const viewerPort = Number(env.VIEWER_PORT ?? 3007);
const panelPort = Number(env.PANEL_PORT ?? 3000);
let agent = null;
let busy = false;

const panel = startPanel({ port: panelPort, viewerPort, gate, onCommand: (text) => handle(teacher, text, "panel") });
console.log(`School Agent panel: http://localhost:${panelPort}`);

// One request from the game chat or the panel. Answers go to both.
async function handle(requester, text, source) {
  panel.emit({ type: "you", who: requester, text });
  const reply = (message, type = "bot") => {
    panel.emit({ type, who: "SchoolAgent", text: message });
    if (bot.entity) bot.chat(message.slice(0, 250));
  };
  if (!agent) return reply("I'm not connected to the world yet.", "error");
  const ask = (question) => {
    panel.emit({ type: "approval", text: question });
    if (source === "chat") bot.chat(question.slice(0, 250));
  };

  const manual = text.match(/^!(\w+)\s*(.*)$/);
  if (manual) {
    const result = await agent.run({ function: { name: manual[1], arguments: manual[2] || "{}" } }, requester, ask);
    panel.emit({ type: "approval-done" });
    return reply(result);
  }
  if (!client) return reply("No Nebius key yet: use !commands, e.g. !look_around.", "error");
  if (busy) return reply("One moment, I'm still on the last request.");
  busy = true;
  try {
    reply(await agent.handle(requester, text, { ask }));
  } catch (error) {
    console.error(error);
    reply("Sorry, I couldn't reach my model.", "error");
  } finally {
    busy = false;
    panel.emit({ type: "approval-done" });
  }
}

bot.once("spawn", () => {
  bot.pathfinder.setMovements(new Movements(bot));
  if (viewerPort) startViewer(bot, { port: viewerPort, firstPerson: env.VIEWER_FIRST_PERSON !== "false" });
  agent = new Agent({
    client,
    model: env.NEBIUS_MODEL ?? "meta-llama/Meta-Llama-3.1-8B-Instruct-fast",
    executors: makeExecutors(bot),
    gate,
    log: (line) => {
      console.log(`  ${line}`);
      panel.emit({ type: "tool", text: line });
    },
  });
  console.log(`Connected as ${bot.username}.`);
  bot.chat(`Hi! Start a message with "${prefix}" and tell me what to do.`);

  bot.on("chat", (username, text) => {
    if (username === bot.username) return;
    if (gate.handleChat(username, text)) return panel.emit({ type: "approval-done" });
    if (text.startsWith("!")) return handle(username, text, "chat");
    const match = text.match(new RegExp(`^${prefix}[,:]?\\s+(.+)`, "i"));
    if (match) handle(username, match[1], "chat");
  });
});

bot.on("kicked", (reason) => console.error("Kicked:", reason));
bot.on("error", (error) => console.error(error));
