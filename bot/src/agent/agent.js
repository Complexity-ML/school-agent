// The agent loop: a request or a goal in, a chain of tool calls on Token Factory, an answer out.
import { FINISH_TOOL, TOOL_DEFINITIONS } from "../bot/tools.js";

export const SYSTEM_PROMPT = `You are School Agent, a friendly helper inside a Minecraft world used in a classroom.
Students give you orders in plain language. Use the tools to act, then answer in one or two short sentences.
Always look around before acting if you are unsure where things are.
Some tools may need the teacher's approval: the system handles that, just call the tool.
Never pretend you did something a tool did not confirm. Answer in the student's language.`;

export const AUTONOMOUS_PROMPT = `You are now in autonomous mode: you are given a goal, not a single order.
Work towards it step by step without waiting for the user. Before each action, say in one short sentence
what you are about to do and why. After acting, check the result (look_around, inventory) before moving on.
If a step fails, try another way. When the goal is reached, or cannot be reached, call finish with a short summary.`;

// Plan mode: the agent writes the program as tool calls; nothing happens in the game.
export const PLAN_PROMPT = `You are in plan mode: your tool calls are not run now. They become cards that the
student reads and runs later. Call the tools in the order they should run, with exact arguments, then
answer in one short sentence describing the program.`;
export const PLANNED = "Planned: this becomes a card, it has not run yet.";
// Answers and tool calls are short, but a reasoning model (Nemotron) thinks first, on the same
// allowance: enough room to think, and still a cap so that a confused model stays cheap.
export const MAX_ANSWER_TOKENS = 2000;
// The bot has one body: tools that move it or change the world take turns, so two runs
// (a cycle and a build, say) never fight over it. Reading and stopping never wait.
const FREE_TOOLS = new Set(["look_around", "inventory", "say", "stop"]);

export class Agent {
  // Either a fixed client/model, or getConfig() + getClient(provider) to follow the
  // agent the student built with cards (tools, instructions, rules, model).
  constructor({ client, model, getConfig, getClient, executors, gate, maxSteps = 6, log = () => {} }) {
    this.client = client;
    this.model = model;
    this.getConfig = getConfig ?? (() => null);
    this.getClient = getClient;
    this.executors = executors;
    this.gate = gate;
    this.maxSteps = maxSteps;
    this.log = log;
    this.body = Promise.resolve();
    this.waiting = 0;
  }

  // options: ask(question) for approvals, onStep(event) to show progress,
  // autonomous (goal mode), maxSteps, signal (AbortSignal to stop),
  // inbox() returning messages sent while the agent works ([{ from, text }]),
  // plan: choose the tools without running them (the student runs the cards later),
  // tools: the cards wired to an Agent card ([{ name, args }]). The agent can use these only;
  // args are the card's settings, used for whatever the model leaves out. model: overrides the bot's.
  async handle(
    requester,
    text,
    { ask = () => {}, onStep = () => {}, autonomous = false, maxSteps, signal, inbox = () => [], plan = false, tools: wired, model: chosen } = {},
  ) {
    const config = this.getConfig();
    const client = this.getClient ? this.getClient(config?.provider) : this.client;
    if (!client) throw new Error(`The model provider "${config?.provider}" is not configured on the server.`);
    const model = chosen ?? config?.model ?? this.model;
    const limit = maxSteps ?? (autonomous ? (config?.maxSteps ?? 30) : this.maxSteps);
    let system = autonomous ? `${SYSTEM_PROMPT}\n\n${AUTONOMOUS_PROMPT}` : SYSTEM_PROMPT;
    if (plan) system += `\n\n${PLAN_PROMPT}`;
    if (config) {
      system += `\n\nYour name is ${config.name}.`;
      if (config.instructions) system += `\nYour student programmed you with these instructions:\n${config.instructions}`;
      if (config.forbiddenBlocks.length) system += `\nNever break or place these blocks: ${config.forbiddenBlocks.join(", ")}.`;
    }
    const defaults = wired && new Map(wired.map((t) => [t.name, t.args ?? {}]));
    if (defaults) {
      system += `\n\nYour student gave you only these tools, with these default settings (used for any argument you leave out):`;
      for (const [name, args] of defaults) system += `\n- ${name} ${JSON.stringify(args)}`;
    }
    const messages = [
      { role: "system", content: system },
      { role: "user", content: autonomous ? `${requester} gives you this goal: ${text}` : `${requester}: ${text}` },
    ];
    const enabled = TOOL_DEFINITIONS.filter(({ function: { name } }) => (!config || config.tools.includes(name)) && (!defaults || defaults.has(name)));
    const tools = autonomous ? [...enabled, FINISH_TOOL] : enabled;
    const budget = config?.tokenBudget ?? Infinity;
    let step = 0;
    let used = 0; // tokens counted by the provider (usage), for this order or goal
    while (step < limit) {
      if (signal?.aborted) return "Stopped by the teacher.";
      for (const note of inbox()) {
        messages.push({ role: "user", content: `${note.from} says while you work: ${note.text}` });
        onStep({ kind: "heard", text: `${note.from}: ${note.text}` });
      }
      const response = await client.chat.completions.create(
        { model, messages, tools, tool_choice: "auto", temperature: config?.creativity ?? 0.2, max_tokens: MAX_ANSWER_TOKENS },
        signal ? { signal } : undefined,
      );
      const usage = response.usage;
      if (usage) {
        used += usage.total_tokens ?? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0);
        onStep({ kind: "usage", tokens: used, budget });
      }
      const { message, finish_reason } = response.choices[0];
      messages.push(message);
      const thought = message.content?.trim();
      if (finish_reason === "length") return "I stopped: my model ran out of room before it could decide.";
      if (!message.tool_calls?.length) return thought || "Done.";
      if (used >= budget) return `I stopped: my token budget (${budget}) is used up.`;
      if (thought) onStep({ kind: "think", text: thought });
      for (const call of message.tool_calls) {
        if (signal?.aborted) return "Stopped by the teacher.";
        step++;
        if (call.function.name === FINISH_TOOL.function.name) {
          return parseArgs(call)?.summary || "Goal finished.";
        }
        if (step > limit) break; // several calls in one answer: the limit still holds
        onStep({ kind: "start", step, name: call.function.name, args: call.function.arguments });
        const result = await this.run(call, requester, ask, { plan, defaults });
        this.log(`${call.function.name}(${call.function.arguments}) -> ${result}`);
        onStep({ kind: "tool", step, name: call.function.name, args: call.function.arguments, result });
        messages.push({ role: "tool", tool_call_id: call.id, content: result });
      }
    }
    return autonomous ? `I stopped after ${limit} steps without finishing the goal.` : "I stopped after too many steps. Can you split the request?";
  }

  async run(call, requester, ask, { plan = false, defaults } = {}) {
    const name = call.function.name;
    const execute = this.executors[name];
    if (!execute) return `Unknown tool ${name}.`;
    if (defaults && !defaults.has(name)) return `The tool ${name} is not one of my cards.`;
    const given = parseArgs(call);
    if (!given) return "The arguments were not valid JSON.";
    const args = { ...defaults?.get(name), ...given };
    const config = this.getConfig();
    if (config && !config.tools.includes(name)) return `The tool ${name} is not one of my cards.`;
    if (config && typeof args.block === "string" && config.forbiddenBlocks.includes(args.block.toLowerCase())) {
      return `My rules forbid touching ${args.block}.`;
    }
    if (plan) return PLANNED;
    if (this.gate?.needsApproval(name, requester, config?.approval)) {
      const what = `${requester} wants me to ${name.replace("_", " ")} ${JSON.stringify(args)}`;
      ask(`${what}. ${this.gate.teacher}, approve? (yes/no)`, name);
      if (!(await this.gate.request(what))) return "The teacher did not approve this action.";
    }
    if (FREE_TOOLS.has(name)) return attempt(execute, args);
    return this.takeTurn(() => attempt(execute, args));
  }

  // One body, one action at a time: runs `action` once the previous ones are done.
  takeTurn(action) {
    this.waiting++;
    const turn = this.body.then(action).finally(() => this.waiting--);
    this.body = turn.catch(() => {});
    return turn;
  }

  get idle() {
    return this.waiting === 0;
  }
}

async function attempt(execute, args) {
  try {
    return String(await execute(args));
  } catch (error) {
    return `Failed: ${error.message}`;
  }
}

function parseArgs(call) {
  try {
    return JSON.parse(call.function.arguments || "{}");
  } catch {
    return null;
  }
}
