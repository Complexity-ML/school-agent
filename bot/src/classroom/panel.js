// Teacher panel and API: the bot's camera page, the live event stream, the agent's
// cards, and the closed MCP server. Listens on localhost only.
import express from "express";
import { fileURLToPath } from "node:url";
import { mcpHandler } from "./mcp.js";

const YES = ["yes", "y", "ok", "oui"];
const NO = ["no", "n", "non"];

export function startPanel({ port, viewerPort, thirdPersonPort, hub, teacher, stopMoving }) {
  const app = express();
  app.use(express.json({ limit: "200kb" }));

  // Refuse requests whose Host is not local (protects against DNS rebinding).
  app.use((req, res, next) => {
    const host = (req.headers.host ?? "").split(":")[0];
    // The School Agent server in Docker reaches this machine under Docker's own name, for MCP only.
    const docker = host === "host.docker.internal" && req.path === "/mcp";
    if (!docker && !["localhost", "127.0.0.1", "[::1]"].includes(host)) return res.status(403).send("Local access only.");
    next();
  });

  app.use(express.static(fileURLToPath(new URL("../../public", import.meta.url))));

  app.get("/api/config", (_req, res) => res.json({ viewerPort, thirdPersonPort, teacher }));
  app.get("/api/status", (_req, res) => res.json(hub.status()));
  app.get("/api/agent", (_req, res) => res.json(hub.describe()));
  app.put("/api/agent", (req, res) => res.json(hub.setConfig({ ...req.body, source: "the teacher panel" })));

  app.get("/api/events", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.flushHeaders();
    const send = (line) => res.write(`data: ${JSON.stringify(line)}\n\n`);
    for (const line of hub.history) send(line);
    send({ type: "status", status: hub.status() });
    if (hub.gate.pending) send({ type: "approval", text: hub.gate.pending.description });
    const unsubscribe = hub.subscribe(send);
    // Heartbeat: if the page stops receiving these, it knows the link is down.
    const heartbeat = setInterval(() => send({ type: "ping", time: Date.now() }), 10_000);
    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // The teacher's chat: orders, goals, messages during a mission, and yes/no for approvals.
  app.post("/api/command", (req, res) => {
    const text = String(req.body?.text ?? "")
      .trim()
      .slice(0, 500);
    if (!text) return res.status(400).json({ error: "empty command" });
    const answer = text.toLowerCase();
    if (hub.gate.pending && (YES.includes(answer) || NO.includes(answer))) {
      hub.gate.answer(YES.includes(answer));
      hub.emit({ type: "you", who: teacher, text });
      hub.emit({ type: "approval-done" });
      hub.emitStatus();
      return res.json({ answered: true });
    }
    const order = hub.submit(teacher, text, { mode: req.body?.mode === "auto" ? "auto" : "ask", source: "panel" });
    res.json({ received: true, id: order.id }); // pong: the order is received, its id follows it
  });

  app.post("/api/approve", (req, res) => {
    const ok = Boolean(req.body?.ok);
    const answered = hub.gate.answer(ok);
    if (answered) {
      hub.emit({ type: "you", who: teacher, text: ok ? "Approved." : "Refused." });
      hub.emit({ type: "approval-done" });
      hub.emitStatus();
    }
    res.json({ answered });
  });

  app.post("/api/stop", (_req, res) => res.json({ stopped: hub.stop(stopMoving) }));

  // Closed MCP server (Streamable HTTP, stateless).
  const mcp = mcpHandler(hub, { stopMoving });
  app.post("/mcp", mcp);
  app.get("/mcp", (_req, res) => res.status(405).set("Allow", "POST").send("Use POST."));
  app.delete("/mcp", (_req, res) => res.status(405).set("Allow", "POST").send("Use POST."));

  app.listen(port, "127.0.0.1");
}
