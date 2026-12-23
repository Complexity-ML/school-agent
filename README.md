# School Agent

**Teach how AI agents work, inside Minecraft.** Students program a Minecraft bot by wiring cards on a
canvas, then hand some of those cards to an AI agent as tools and watch what it decides to do.

- **Cards**: look around, mine, craft, build a house, take shelter, conditions, schedules. No model, fully predictable.
- **Agent card**: a goal in plain language. An open model on [Nebius Token Factory](https://tokenfactory.nebius.com),
  by default NVIDIA Nemotron 3.5 Super VL (`nvidia/Nemotron-3.5-Super-VL`), chooses, step by step, among the cards wired to its *Tools* port, and nothing else.
- **Sensors**: every card sees the bot's health, hunger, night and nearby monsters. The bot works day and night and fights back; monsters stronger than it interrupt the current action and send it to shelter.
- **Live camera**: the bot is visible in the browser, with its path, its target and nearby enemies.

The interface is in English (US) and French: account menu → Language.

## Run it

You need Docker, Node.js 22 or later, and a Nebius Token Factory API key for the Agent card.

```bash
# 1. A local Minecraft server (starting it means you accept the Minecraft EULA)
cd bot && docker compose up -d

# 2. The bot. Put your key in .env: NEBIUS_API_KEY=...
cp .env.example .env
npm install && npm start

# 3. The app, in another terminal, from the root of the repository
docker compose up --build
```

Open http://localhost:8080 and create an account. The key stays in `bot/.env`: the interface can neither read nor change it.

## Try the agent

1. Create a project and add a **Manual start**, an **Agent**, and a few Minecraft cards such as **Look around**, **Mine** and **Take shelter**.
2. Wire the start to the agent, then the top of each Minecraft card to the agent's **Tools** port.
3. Write a goal, set the maximum number of actions, and click **Run**.

Without a key, everything but the agent works. For a first automatic flow, pick a ready-made goal in the palette, such as **Wood: 8 logs**.

## How it works

| Part | Role |
| --- | --- |
| `web/` | React canvas, shared live between users (Yjs) |
| `crates/school-agent-core` | Rust: card catalog, typed wires, execution plan |
| `crates/school-agent-server` | Rust: API, accounts, flow execution on Temporal, MCP server |
| `bot/` | Node.js: Mineflayer bot, its tools and sensors, and the agent loop on Nebius Token Factory |

The server runs the cards and calls the bot over MCP. For an Agent card, the bot sends the goal and the wired tools to the
model, runs the tool it chooses, returns the result, and repeats until the goal is reached or the action or token limit is hit.

## Tests

```bash
cargo test
cd bot && npm test
```

## License

[MIT](LICENSE)
