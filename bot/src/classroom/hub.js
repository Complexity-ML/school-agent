// The hub: every order, from the game chat, the teacher panel or the MCP server, goes
// through here. It runs the agent, keeps its live status (including the state of each
// card) and sends every event to one stream that the panel shows and MCP can read.
import { ALL_TOOLS, MODELS } from "../agent/config.js";
import { providerInfo } from "../agent/providers.js";
import { TOOL_DEFINITIONS } from "../bot/tools.js";

const REFUSED = /^(The teacher did not approve|My rules forbid|The tool .* is not one of my cards)/;
const FAILED = /^(Failed:|Unknown tool|The arguments were not valid)/;
const parseJson = (text) => {
  try {
    return JSON.parse(text || "{}");
  } catch {
    return {};
  }
};
const orderOk = (answer) => !/^(Sorry|I'm not connected|I'm already|Stopped|I stopped)/.test(answer);

export class Hub {
  constructor({ store, gate, env = {}, chat = () => {}, log = () => {} }) {
    this.store = store;
    this.gate = gate;
    this.env = env;
    this.chat = chat;
    this.log = log;
    this.agent = null;
    this.executors = null;
    this.history = [];
    this.listeners = new Set();
    this.run = null; // { controller, mode, requester, request, step, startedAt, inbox }
    this.cards = {};
    store.onChange((config) => this.emit({ type: "config", config }));
  }

  // ping() resolves true when the Minecraft server answers (pong).
  // state() describes the bot after an action (inventory counts, health...), for the cards' conditions.
  attach(agent, executors, { ping = async () => true, state = () => ({}) } = {}) {
    this.agent = agent;
    this.executors = executors;
    this.ping = ping;
    this.state = state;
    this.emitStatus();
  }

  // The Minecraft connection ended: no agent until the bot connects again.
  detach() {
    this.run?.controller.abort();
    this.agent = null;
    this.executors = null;
    this.emitStatus();
  }

  // ---- events
  emit(event) {
    const line = { time: Date.now(), ...event };
    if (!["status", "config", "approval-done"].includes(event.type)) {
      this.history.push(line);
      if (this.history.length > 300) this.history.shift();
    }
    for (const listener of this.listeners) listener(line);
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  activity(limit = 30) {
    return this.history
      .filter((e) => e.type !== "order-done")
      .slice(-limit)
      .map(({ time, id, type, who, text }) => ({ time: new Date(time).toISOString(), order: id, type, who, text }));
  }

  // ---- status, like Plateau's get_status
  status() {
    const r = this.run;
    return {
      connected: Boolean(this.agent),
      agent: this.store.get().name,
      running: Boolean(r),
      mode: r?.mode ?? null,
      requester: r?.requester ?? null,
      request: r?.request ?? null,
      step: r?.step ?? 0,
      maxSteps: r ? (r.maxSteps ?? (r.mode === "auto" ? this.store.get().maxSteps : 6)) : null,
      startedAt: r ? new Date(r.startedAt).toISOString() : null,
      pendingApproval: this.gate.pending?.description ?? null,
      cards: this.cards,
      progress: this.progress ?? null,
      health: this.health ?? {},
    };
  }

  emitStatus() {
    this.emit({ type: "status", status: this.status() });
  }

  setHealth(health) {
    this.health = health;
    this.emitStatus();
  }

  // Building progress, shown live ("block 34/120").
  setProgress(progress) {
    this.progress = progress.done >= progress.total ? null : progress;
    const now = Date.now();
    if (!this.progress || !this.lastProgress || now - this.lastProgress > 400) {
      this.lastProgress = now;
      this.emitStatus();
    }
  }

  // A reflex acted on its own (eating, self-defence).
  reflex(text) {
    if (text === this.lastReflex && Date.now() - this.lastReflexAt < 5000) return;
    this.lastReflex = text;
    this.lastReflexAt = Date.now();
    this.emit({ type: "info", text });
  }

  setCard(name, status, message = "") {
    this.cards = { ...this.cards, [name]: { status, message: message.slice(0, 200) } };
    this.emitStatus();
  }

  // ---- the agent's program
  describe() {
    return {
      config: this.store.get(),
      availableTools: TOOL_DEFINITIONS.map((t) => ({ name: t.function.name, description: t.function.description })),
      models: MODELS,
      providers: providerInfo(this.env),
    };
  }

  setConfig(changes) {
    const unknown = [...(changes.tools ?? []), ...(changes.approval ?? [])].filter((t) => !ALL_TOOLS.includes(t));
    const config = this.store.set(changes);
    this.emit({ type: "info", text: `The agent's cards were updated${changes.source ? ` by ${changes.source}` : ""}.` });
    return unknown.length ? { config, ignored: unknown } : { config };
  }

  async look() {
    if (!this.executors) return "The bot is not connected to the world yet.";
    return `${this.executors.look_around()} Inventory: ${this.executors.inventory()}`;
  }

  // ---- orders
  // Returns the agent's answer. mode: "ask" (one order) or "auto" (a goal).
  //
  // Ping/pong: every order gets an id. The "you" event is the acknowledgement (ping
  // received); the "order-done" event with the same id closes it (pong), ok or not.
  submit(requester, text, options = {}) {
    const id = (this.orderSeq = (this.orderSeq ?? 0) + 1);
    const done = this.runOrder(id, requester, text, options);
    done.then(
      (answer) => this.emit({ type: "order-done", id, ok: orderOk(answer) }),
      () => this.emit({ type: "order-done", id, ok: false }),
    );
    done.id = id;
    return done;
  }

  // steps: an optional array that receives each tool the agent used ({ name, args, result }).
  // plan: the agent chooses its tools without running them.
  // tools, maxSteps, model: the settings of an Agent card (see Agent.handle).
  async runOrder(id, requester, text, { mode = "ask", source = "panel", steps, plan = false, tools, maxSteps, model } = {}) {
    const autonomous = mode === "auto";
    this.emit({ type: "you", id, who: requester, text: autonomous ? `Goal: ${text}` : text });
    const reply = (message, type = "bot") => {
      this.emit({ type, id, who: this.store.get().name, text: message });
      this.chat(message);
      return message;
    };
    if (!this.agent) return reply("I'm not connected to the world yet.", "error");

    const ask = (question, tool) => {
      if (tool) this.setCard(tool, "waiting", "Waiting for the teacher");
      this.emit({ type: "approval", text: question });
      this.emitStatus();
      if (source === "chat") this.chat(question);
    };

    const manual = text.match(/^!(\w+)\s*(.*)$/);
    if (manual) {
      const name = manual[1];
      this.setCard(name, "running");
      const result = await this.agent.run({ function: { name, arguments: manual[2] || "{}" } }, requester, ask);
      this.finishCard(name, result);
      this.emit({ type: "approval-done" });
      return reply(result);
    }

    if (this.run) {
      // Talking to the agent while it works: the message joins the run in progress.
      if (!autonomous) {
        this.run.inbox.push({ from: requester, text });
        return "Message passed to the agent.";
      }
      return reply("I'm already on a goal. Stop it first, or send me a message.", "error");
    }

    const run = { controller: new AbortController(), mode, maxSteps, requester, request: text, step: 0, startedAt: Date.now(), inbox: [] };
    this.run = run;
    this.lastTokens = 0;
    this.cards = {};
    this.emitStatus();
    const onStep = (event) => {
      if (event.kind === "usage") return void (run.tokens = event.tokens);
      if (event.kind === "think") return this.emit({ type: "think", text: event.text });
      if (event.kind === "heard") return this.emit({ type: "heard", text: event.text });
      if (event.kind === "start") {
        run.step = event.step;
        return this.setCard(event.name, "running", event.args);
      }
      this.finishCard(event.name, event.result);
      steps?.push({ name: event.name, args: parseJson(event.args), result: event.result });
      this.emit({ type: "step", text: `Step ${event.step} · ${event.name} ${event.args === "{}" ? "" : event.args}\n→ ${event.result}` });
    };
    try {
      const answer = await this.agent.handle(requester, text, {
        ask,
        onStep,
        autonomous,
        signal: run.controller.signal,
        inbox: () => run.inbox.splice(0),
        plan,
        tools,
        maxSteps,
        model,
      });
      return reply(answer, autonomous ? "done" : "bot");
    } catch (error) {
      if (run.controller.signal.aborted) return reply("Stopped by the teacher.", "error");
      this.log(error);
      return reply(`Sorry, I couldn't reach my model (${error.message}).`, "error");
    } finally {
      this.run = null;
      this.lastTokens = run.tokens ?? 0;
      if (run.tokens) this.emit({ type: "usage", text: `${run.tokens} tokens used` });
      this.emit({ type: "approval-done" });
      this.emitStatus();
    }
  }

  // For callers that need the outcome (the School Agent engine, through MCP): waits for the
  // order to finish and says whether it worked.
  async order(requester, text, options = {}) {
    const offline = await this.checkPing();
    if (offline) return { ...offline, steps: [] };
    const steps = [];
    const result = await this.submit(requester, text, { ...options, steps });
    return { ok: orderOk(result), result, steps, tokens: this.lastTokens ?? 0, state: this.state() };
  }

  // Runs one tool directly, like a "!tool {json}" command, and waits for it.
  async useTool(requester, name, args = {}) {
    const offline = await this.checkPing();
    if (offline) return offline;
    const result = await this.submit(requester, `!${name} ${JSON.stringify(args)}`, { source: "mcp" });
    return { ok: orderOk(result) && !REFUSED.test(result) && !FAILED.test(result), result, state: this.state() };
  }

  // Ping/pong before acting: no answer means a clear failure, not a silent wait.
  async checkPing() {
    if (!this.agent) return { ok: false, result: "I'm not connected to the world yet." };
    if (!(await this.ping())) return { ok: false, result: "The Minecraft server did not answer the ping." };
    return null;
  }

  finishCard(name, result) {
    const status = REFUSED.test(result) ? "refused" : FAILED.test(result) ? "error" : "ok";
    this.setCard(name, status, result);
  }

  startGoal(requester, goal, source) {
    if (this.run) return "The agent is already busy. Stop it first.";
    this.submit(requester, goal, { mode: "auto", source });
    return `Goal started: ${goal}. Follow it with get_activity or get_status.`;
  }

  stop(stopMoving = () => {}) {
    if (!this.run) return false;
    this.run.controller.abort();
    this.gate.answer(false);
    stopMoving();
    return true;
  }
}
