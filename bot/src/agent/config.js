// The agent a student builds with cards: its name, brain, tools and rules.
// The builder page and the MCP server both edit this, the agent loop reads it.
import fs from "node:fs";
import path from "node:path";
import { TOOL_DEFINITIONS } from "../bot/tools.js";

export const ALL_TOOLS = TOOL_DEFINITIONS.map((t) => t.function.name);

// Open models listed in the Nebius Token Factory docs. To check against the live
// model list (GET /v1/models) once a key is available.
export const MODELS = [
  "nvidia/Nemotron-3.5-Super-VL",
  "meta-llama/Meta-Llama-3.1-8B-Instruct-fast",
  "Qwen/Qwen3-30B-A3B-Instruct-2507",
  "Qwen/Qwen3-235B-A22B-Instruct-2507",
  "deepseek-ai/DeepSeek-V4.1-Flash",
  "moonshotai/Kimi-K2.6",
];

export const DEFAULT_CONFIG = {
  name: "Scout",
  provider: "nebius",
  model: MODELS[0],
  instructions: "You are curious and careful. Explain what you do in simple words.",
  creativity: 0.2,
  tools: [
    "look_around",
    "inventory",
    "come_to_player",
    "follow_player",
    "go_to",
    "stop",
    "say",
    "dig_block",
    "place_block",
    "craft_item",
    "eat",
    "build_plan",
    "build_home",
    "take_shelter",
    "decorate_home",
    "explore",
    "hunt",
    "smelt_item",
  ],
  // Optional rule card: tools that wait for the teacher. Empty by default, mining is not dangerous.
  approval: [],
  forbiddenBlocks: [],
  maxSteps: 20,
  // Tokens the model may use for one order or goal: the agent stops when they are used up.
  tokenBudget: 20000,
  // Reflexes (rule cards): they run on their own, outside the model.
  autoEat: true,
  selfDefense: true,
  layout: {},
};

// Checks and cleans a config coming from the builder or the MCP server.
export function normalize(input = {}) {
  const c = { ...DEFAULT_CONFIG, ...input };
  const name = String(c.name ?? "")
    .trim()
    .slice(0, 24);
  return {
    name: name || DEFAULT_CONFIG.name,
    provider: ["nebius", "openai_compatible", "ollama"].includes(c.provider) ? c.provider : "nebius",
    model: String(c.model || DEFAULT_CONFIG.model).slice(0, 120),
    instructions: String(c.instructions ?? "").slice(0, 2000),
    creativity: clamp(Number(c.creativity), 0, 1, DEFAULT_CONFIG.creativity),
    tools: unique(c.tools).filter((t) => ALL_TOOLS.includes(t)),
    knownTools: ALL_TOOLS,
    approval: unique(c.approval).filter((t) => ALL_TOOLS.includes(t)),
    forbiddenBlocks: unique(c.forbiddenBlocks)
      .map((b) => String(b).trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 50),
    maxSteps: Math.round(clamp(Number(c.maxSteps), 1, 50, DEFAULT_CONFIG.maxSteps)),
    tokenBudget: Math.round(clamp(Number(c.tokenBudget), 1000, 200000, DEFAULT_CONFIG.tokenBudget)),
    autoEat: c.autoEat !== false,
    selfDefense: c.selfDefense !== false,
    layout: typeof c.layout === "object" && c.layout ? c.layout : {},
  };
}

export class ConfigStore {
  constructor(file) {
    this.file = file;
    this.listeners = new Set();
    this.config = normalize(this.read());
  }

  read() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8"));
      // A tool added since this file was written is new to the student, not refused by them: give it.
      const known = saved.knownTools ?? ALL_TOOLS.filter((t) => !["decorate_home", "explore", "hunt", "smelt_item"].includes(t));
      return saved.tools ? { ...saved, tools: [...saved.tools, ...DEFAULT_CONFIG.tools.filter((t) => !known.includes(t))] } : saved;
    } catch {
      return {};
    }
  }

  get() {
    return this.config;
  }

  set(next) {
    this.config = normalize({ ...this.config, ...next });
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.config, null, 2));
    for (const listener of this.listeners) listener(this.config);
    return this.config;
  }

  onChange(listener) {
    this.listeners.add(listener);
  }
}

function clamp(n, min, max, fallback) {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function unique(list) {
  return Array.isArray(list) ? [...new Set(list.map(String))] : [];
}
