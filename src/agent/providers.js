// Model providers. All speak the OpenAI chat-completions API with function calling.
// Keys come only from the server's environment: the builder and the MCP server can
// choose a provider, never read or change a key.
import OpenAI from "openai";
import { MODELS } from "./config.js";

export const PROVIDERS = {
  nebius: {
    label: "Nebius Token Factory",
    baseURL: (env) => env.NEBIUS_BASE_URL || "https://api.tokenfactory.nebius.com/v1/",
    key: (env) => env.NEBIUS_API_KEY,
    models: MODELS,
  },
  openai_compatible: {
    label: "Other OpenAI-compatible API",
    baseURL: (env) => env.LLM_BASE_URL,
    key: (env) => env.LLM_API_KEY,
    models: [],
  },
  ollama: {
    label: "Ollama (local)",
    baseURL: (env) => env.OLLAMA_BASE_URL || "http://localhost:11434/v1/",
    key: () => "ollama",
    models: [],
  },
};

// What the builder may show: which providers are usable, never the keys.
export function providerInfo(env) {
  return Object.entries(PROVIDERS).map(([id, p]) => ({
    id,
    label: p.label,
    ready: Boolean(p.baseURL(env) && p.key(env)),
    models: p.models,
  }));
}

export function makeClientFactory(env) {
  const cache = new Map();
  return (providerId) => {
    const p = PROVIDERS[providerId] ?? PROVIDERS.nebius;
    const baseURL = p.baseURL(env);
    const apiKey = p.key(env);
    if (!baseURL || !apiKey) return null;
    if (!cache.has(providerId)) cache.set(providerId, new OpenAI({ baseURL, apiKey }));
    return cache.get(providerId);
  };
}
