// Health: a real ping/pong with every part of School Agent, every few seconds.
// Each check returns { ok, ms, detail }. The panel shows them as status lights and
// the MCP status includes them.
import { serverReady } from "../bot/survival.js";
import { PROVIDERS } from "../agent/providers.js";

const timed = async (fn) => {
  const t0 = performance.now();
  try {
    const detail = await fn();
    return { ok: true, ms: Math.round(performance.now() - t0), detail };
  } catch (error) {
    return { ok: false, ms: Math.round(performance.now() - t0), detail: error.message };
  }
};

const withTimeout = (promise, ms, what) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} did not answer`)), ms))]);

export function startHealth({ bot, env, getConfig, viewerPort, panelPort, onUpdate, everyMs = 10_000 }) {
  let modelCache = { at: 0, result: null, provider: null };

  const checks = {
    // Minecraft server: ping_request / ping_response round trip.
    minecraft: () =>
      timed(async () => {
        if (!bot.entity) throw new Error("not connected");
        const answered = await withTimeout(
          serverReady(bot, 2000).then((ok) => ok || Promise.reject(new Error("no pong"))),
          2500,
          "the server",
        );
        if (!answered) throw new Error("no pong");
        return `tab ping ${bot.player?.ping ?? "?"} ms`;
      }),

    bot: () =>
      timed(async () => {
        if (!bot.entity) throw new Error("not spawned");
        return bot.game?.gameMode === "creative" ? "creative" : `health ${Math.round(bot.health)}/20, food ${bot.food}/20`;
      }),

    camera: () =>
      timed(async () => {
        if (!viewerPort) throw new Error("disabled");
        const res = await withTimeout(fetch(`http://127.0.0.1:${viewerPort}/`), 2000, "the camera");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return `port ${viewerPort}`;
      }),

    // Model provider: list its models (cached a minute, it costs nothing but time).
    model: async () => {
      const { provider } = getConfig();
      if (modelCache.provider === provider && Date.now() - modelCache.at < 60_000 && modelCache.result) return modelCache.result;
      const p = PROVIDERS[provider] ?? PROVIDERS.nebius;
      const result = await timed(async () => {
        const base = p.baseURL(env);
        const key = p.key(env);
        if (!base || !key) throw new Error(`no key for ${p.label}`);
        const res = await withTimeout(fetch(new URL("models", base), { headers: { Authorization: `Bearer ${key}` } }), 5000, p.label);
        if (!res.ok) throw new Error(`${p.label}: HTTP ${res.status}`);
        return p.label;
      });
      modelCache = { at: Date.now(), result, provider };
      return result;
    },

    // MCP server: the protocol's own ping method.
    mcp: () =>
      timed(async () => {
        const res = await withTimeout(
          fetch(`http://127.0.0.1:${panelPort}/mcp`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
          }),
          2000,
          "the MCP server",
        );
        const body = await res.text();
        if (!res.ok || !body.includes('"result"')) throw new Error(`HTTP ${res.status}`);
        return "ping ok";
      }),
  };

  let state = {};
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const names = Object.keys(checks);
      const results = await Promise.all(names.map((n) => checks[n]()));
      state = Object.fromEntries(names.map((n, i) => [n, results[i]]));
      onUpdate(state);
    } finally {
      running = false;
    }
  };
  run();
  const timer = setInterval(run, everyMs);
  return { get: () => state, refresh: run, stop: () => clearInterval(timer) };
}
