// Teacher panel: the bot's camera, a command box, the activity log and pending approvals.
import express from "express";
import { fileURLToPath } from "node:url";

export function startPanel({ port, viewerPort, onCommand, gate }) {
  const app = express();
  const clients = new Set();
  const history = [];

  const emit = (event) => {
    const line = { time: Date.now(), ...event };
    history.push(line);
    if (history.length > 200) history.shift();
    for (const res of clients) res.write(`data: ${JSON.stringify(line)}\n\n`);
  };

  app.use(express.json());
  app.use(express.static(fileURLToPath(new URL("../public", import.meta.url))));

  app.get("/api/config", (_req, res) => res.json({ viewerPort }));

  app.get("/api/events", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.flushHeaders();
    for (const line of history) res.write(`data: ${JSON.stringify(line)}\n\n`);
    if (gate.pending) res.write(`data: ${JSON.stringify({ type: "approval", text: gate.pending.description })}\n\n`);
    clients.add(res);
    req.on("close", () => clients.delete(res));
  });

  app.post("/api/command", (req, res) => {
    const text = String(req.body?.text ?? "").trim();
    if (!text) return res.status(400).json({ error: "empty command" });
    res.json({ ok: true });
    onCommand(text);
  });

  app.post("/api/approve", (req, res) => {
    const ok = Boolean(req.body?.ok);
    res.json({ answered: gate.answer(ok) });
  });

  app.listen(port, "127.0.0.1");
  return { emit };
}
