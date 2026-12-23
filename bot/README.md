# School Agent

<img src="public/logo.svg" width="72" alt="School Agent logo">

A Minecraft agent for the classroom. Students give it orders in plain language in the
game chat ("agent, bring me some wood"). An open model on **Nebius Token Factory**
turns each order into actions, and the bot carries them out. Give it a goal in
autonomous mode and it chains the steps on its own: look, act, check, until it is done.

Students learn how an AI agent works by programming one: they choose its model, write
its instructions, give it tool cards (it can only do what its tools allow) and rule
cards (forbidden blocks, step limit, token budget), then watch it think and act.

Built for the [Nebius AI Builder Hackathon](https://nebiusaibuilderhackathon.devpost.com/).

## How it works

```
student chat ──> agent loop ──> Nebius Token Factory (open model, function calling)
                     │                       │
                     │  <── tool calls ──────┘
                     ▼
              Mineflayer bot acts in the world, result goes back to the model
```

- `src/agent/agent.js`: the loop. It sends the request and the tool list to Token Factory,
  runs the tool calls the model returns, and feeds the results back, within a step limit and a token budget.
- `src/bot/tools.js`: the tools (look around, mine, craft, smelt, build, hunt, explore, take shelter...) as JSON
  schemas, and their Mineflayer implementations.
- `src/bot/strategy.js`, `tactics.js`: the strategies School Agent sends (a rule and a list of moves), and the moves
  themselves. The bot has no strategy of its own.
- `src/bot/fight.js`, `breath.js`, `survival.js`: the reflexes (strike what is in reach, eat, breathe) and the sensors. `sight.js`, `gallery.js`: fair-play mining.
- `src/agent/config.js`: the agent's cards (name, provider, model, instructions, tools, rules).
- `src/agent/providers.js`: Nebius Token Factory by default; any OpenAI-compatible API or a
  local Ollama also work. Keys stay in the server's environment.
- `src/classroom/hub.js`: every order (game chat, panel, MCP) goes through it; it keeps the live
  status of the run and of each card, and one event stream.
- `src/classroom/mcp.js`: a closed MCP server at `/mcp`. An MCP client (Claude, for example) can
  read and program this agent, look at its world, give it orders or goals, stop it and
  read its status and activity. It can never read a key, or reach anything outside the game.
- `src/classroom/panel.js` and `public/`: the teacher panel, a web page with the bot's camera in
  full screen, a command bar and the agent's last steps.

Token Factory is called directly through its OpenAI-compatible API
(`https://api.tokenfactory.nebius.com/v1/`), with no third-party router.

## Run it

`docker compose up --build` at the root of the repository starts everything, this bot included. To run the bot outside
Docker, for example to work on it, follow the steps below, then start only the app from the root with
`SCHOOL_AGENT_BOT_URL=http://host.docker.internal:3000 docker compose up school-agent`, without the ports 3007 and 3008
in `docker-compose.yml`: the bot opens them itself.

Requirements: Node.js 22 or newer, a Nebius Token Factory API key, a Minecraft Java
server (a local one is provided) and Minecraft Java Edition to join it.

```bash
npm install
cp .env.example .env        # then put your key in NEBIUS_API_KEY and your name in TEACHER
docker compose up -d        # local Paper 1.21.4 server, offline mode, anti-xray on
npm start
```

Open the teacher panel at http://localhost:3000: you see what the bot sees and can
give it orders from the command bar. Students can also join `localhost` from
Minecraft 1.21.4 and type in the chat:

```
agent come to me
agent what do you see around you?
agent cut 3 oak logs
agent goal: build a small shelter    <- autonomous mode
```

In the panel, choose **Autonomous** to give a goal, type a message while it works to
steer it, and press **Stop** at any time.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `NEBIUS_API_KEY` | (required) | Token Factory API key |
| `MC_HOST`, `MC_PORT` | `localhost`, `25565` | Minecraft server |
| `MC_USERNAME`, `MC_AUTH` | `SchoolAgent`, `offline` | Bot account (`microsoft` for online servers) |
| `TEACHER` | `Teacher` | Name shown in the panel |
| `LLM_BASE_URL`, `LLM_API_KEY` | empty | Optional other OpenAI-compatible provider |
| `OLLAMA_BASE_URL` | `http://localhost:11434/v1/` | Optional local Ollama |
| `CALL_PREFIX` | `agent` | Word that starts a request |
| `PANEL_PORT` | `3000` | Teacher panel |
| `VIEWER_PORT`, `VIEWER_FIRST_PERSON` | `3007`, `true` | Bot camera (prismarine-viewer); `0` disables it |

Without `NEBIUS_API_KEY` the bot runs in manual mode: `!tool_name {json}` commands
(for example `!look_around` or `!dig_block {"block":"oak_log"}`) call a tool directly.

## Tests

```bash
npm test
```

The tests replace Token Factory with a scripted client, so they run without a key or a server.

## License

[MIT](LICENSE)
