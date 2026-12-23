// A closed MCP server: an MCP client (Claude, for example) can only see and program
// this School Agent and act in its Minecraft world. It acts with a student's rights:
// risky actions still wait for the teacher, and it can never approve them, read keys,
// or reach anything outside the game.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const INSTRUCTIONS = `School Agent: a classroom Minecraft agent. You can read and change how the agent is
programmed (its cards: name, model, instructions, tools, rules), look at its world, give it orders or a goal,
stop it, and read its recent activity. Breaking or placing blocks may wait for the teacher's approval,
which only a human can give in the teacher panel or the game chat. Nothing here reaches outside the game.`;

const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

const MCP_USER = "MCP client";

// Result for callers that chain actions (the School Agent engine): text plus { ok, result }.
const outcome = (value) => ({ ...text(value.result), structuredContent: value });

export function buildMcpServer(hub, { stopMoving } = {}) {
  const server = new McpServer({ name: "school-agent", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "get_agent",
    {
      title: "Get the agent",
      description: "The agent's cards (name, provider, model, instructions, tools, rules) and what can be chosen.",
      annotations: { readOnlyHint: true },
    },
    async () => text(hub.describe()),
  );

  server.registerTool(
    "get_status",
    {
      title: "Live status",
      description:
        "Is the agent running, on which order or goal, at which step, is an approval pending, and the live state of each tool card (running, ok, error, waiting, refused).",
      annotations: { readOnlyHint: true },
    },
    async () => text(hub.status()),
  );

  server.registerTool(
    "update_agent",
    {
      title: "Program the agent",
      description: "Change some of the agent's cards. Only the fields given are changed. Tools must come from get_agent's availableTools.",
      inputSchema: {
        name: z.string().max(24).optional(),
        provider: z.enum(["nebius", "openai_compatible", "ollama"]).optional(),
        model: z.string().max(120).optional(),
        instructions: z.string().max(2000).optional(),
        creativity: z.number().min(0).max(1).optional(),
        tools: z.array(z.string()).optional(),
        approval: z.array(z.string()).optional().describe("Tools that wait for the teacher's approval"),
        forbiddenBlocks: z.array(z.string()).optional(),
        maxSteps: z.number().int().min(1).max(50).optional(),
        autoEat: z.boolean().optional().describe("Reflex: eat when hungry"),
        selfDefense: z.boolean().optional().describe("Reflex: fight monsters that come close"),
      },
    },
    async (changes) => text(hub.setConfig({ ...changes, source: "an MCP client" })),
  );

  server.registerTool(
    "look_around",
    { title: "Look around", description: "What the bot sees: position, nearby players and blocks, inventory.", annotations: { readOnlyHint: true } },
    async () => text(await hub.look()),
  );

  server.registerTool(
    "send_order",
    {
      title: "Give an order",
      description: "Give the agent one order in plain language and wait for its answer (it may wait for the teacher's approval).",
      inputSchema: { order: z.string().min(1).max(500) },
    },
    async ({ order }) => outcome(await hub.order(MCP_USER, order, { source: "mcp" })),
  );

  server.registerTool(
    "chat",
    {
      title: "Chat with the agent",
      description:
        "Talk to the agent. mode act: it acts in the game now. mode program: it only chooses the tools (nothing happens in the game). Both return its answer and the tools it used or planned, in order ({ name, args }).",
      inputSchema: { text: z.string().min(1).max(500), mode: z.enum(["act", "program"]) },
    },
    async ({ text: message, mode }) => outcome(await hub.order(MCP_USER, message, { source: "mcp", plan: mode === "program" })),
  );

  server.registerTool(
    "use_tool",
    {
      title: "Use one tool",
      description:
        "Run one of the bot's tools directly (no model), with its arguments, and wait for the result. The tools and their arguments are those of get_agent's availableTools.",
      inputSchema: { tool: z.string().min(1).max(40), args: z.record(z.string(), z.unknown()).optional() },
    },
    async ({ tool, args }) => outcome(await hub.useTool(MCP_USER, tool, args ?? {})),
  );

  server.registerTool(
    "run_goal",
    {
      title: "Run a goal",
      description:
        "Run the agent in autonomous mode on a goal and wait until it ends (goal reached, impossible, or stopped). Returns its summary. tools limits the agent to these tools, args being their default arguments.",
      inputSchema: {
        goal: z.string().min(1).max(500),
        tools: z
          .array(z.object({ name: z.string().max(40), args: z.record(z.string(), z.unknown()).optional() }))
          .min(1)
          .max(40)
          .optional(),
        maxSteps: z.number().int().min(1).max(50).optional(),
        model: z.string().max(120).optional(),
      },
    },
    async ({ goal, ...settings }) => outcome(await hub.order(MCP_USER, goal, { mode: "auto", source: "mcp", ...settings })),
  );

  server.registerTool(
    "start_goal",
    {
      title: "Start a goal",
      description: "Start the agent in autonomous mode on a goal. Returns at once; follow it with get_activity and stop it with stop.",
      inputSchema: { goal: z.string().min(1).max(500) },
    },
    async ({ goal }) => text(hub.startGoal(MCP_USER, goal, "mcp")),
  );

  server.registerTool("stop", { title: "Stop", description: "Stop the agent's current order or goal and stop moving." }, async () =>
    text(hub.stop(stopMoving) ? "Stopped." : "Nothing was running."),
  );

  server.registerTool(
    "get_state",
    {
      title: "Bot state",
      description: "The bot's state right now: inventory, health, food, position, sensors (night, enemy, hunger, danger...), house. Read only.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const state = hub.state();
      return { ...text(state), structuredContent: state };
    },
  );

  server.registerTool(
    "get_activity",
    {
      title: "Recent activity",
      description: "The latest events: orders, the agent's steps and thoughts, answers, approvals.",
      inputSchema: { limit: z.number().int().min(1).max(100).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      const events = hub.activity(limit ?? 30);
      return { ...text(events), structuredContent: { events } };
    },
  );

  return server;
}

// Express handler for POST /mcp, stateless: one server and transport per request.
export function mcpHandler(hub, options) {
  return async (req, res) => {
    const server = buildMcpServer(hub, options);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("MCP error:", error);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  };
}
