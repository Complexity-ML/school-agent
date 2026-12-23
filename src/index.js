// Entry point: connects the bot to a Minecraft server and the model on Nebius Token Factory.
import mineflayer from "mineflayer";
import pathfinderPkg from "mineflayer-pathfinder";
import OpenAI from "openai";
import { Agent } from "./agent.js";
import { ApprovalGate } from "./approval.js";
import { makeExecutors } from "./tools.js";

const { pathfinder, Movements } = pathfinderPkg;
const env = process.env;

if (!env.NEBIUS_API_KEY) {
  console.error("Set NEBIUS_API_KEY (see .env.example).");
  process.exit(1);
}

const client = new OpenAI({
  baseURL: env.NEBIUS_BASE_URL ?? "https://api.tokenfactory.nebius.com/v1/",
  apiKey: env.NEBIUS_API_KEY,
});

const bot = mineflayer.createBot({
  host: env.MC_HOST ?? "localhost",
  port: Number(env.MC_PORT ?? 25565),
  username: env.MC_USERNAME ?? "SchoolAgent",
  auth: env.MC_AUTH ?? "offline",
});
bot.loadPlugin(pathfinder);

const gate = new ApprovalGate({ teacher: env.TEACHER });
const prefix = (env.CALL_PREFIX ?? "agent").toLowerCase();
let busy = false;

bot.once("spawn", () => {
  bot.pathfinder.setMovements(new Movements(bot));
  const agent = new Agent({
    client,
    model: env.NEBIUS_MODEL ?? "meta-llama/Meta-Llama-3.1-8B-Instruct-fast",
    executors: makeExecutors(bot),
    gate,
    log: (line) => console.log(`  ${line}`),
  });
  bot.chat(`Hi! Start a message with "${prefix}" and tell me what to do.`);

  bot.on("chat", async (username, text) => {
    if (username === bot.username) return;
    if (gate.handleChat(username, text)) return;
    const match = text.match(new RegExp(`^${prefix}[,:]?\\s+(.+)`, "i"));
    if (!match) return;
    if (busy) return bot.chat("One moment, I'm still on the last request.");
    busy = true;
    console.log(`${username}: ${match[1]}`);
    try {
      bot.chat(await agent.handle(username, match[1], { ask: (q) => bot.chat(q) }));
    } catch (error) {
      console.error(error);
      bot.chat("Sorry, I couldn't reach my model.");
    } finally {
      busy = false;
    }
  });
});

bot.on("kicked", (reason) => console.error("Kicked:", reason));
bot.on("error", (error) => console.error(error));
