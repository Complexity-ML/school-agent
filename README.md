# School Agent

<img src="public/logo.svg" width="72" alt="School Agent logo">

A Minecraft agent for the classroom. Students give it orders in plain language in the
game chat ("agent, bring me some wood"). An open model on **Nebius Token Factory**
turns each order into actions, and the bot carries them out. Actions that change the
world, breaking or placing blocks, wait for the teacher to type `yes` in the chat.

Students learn how an AI agent works by watching one: it looks around, picks a
tool, reports what it did, and asks a human before acting where it matters.

Built for the [Nebius AI Builder Hackathon](https://nebiusaibuilderhackathon.devpost.com/).

## How it works

```
student chat ──> agent loop ──> Nebius Token Factory (open model, function calling)
                     │                       │
                     │  <── tool calls ──────┘
                     ▼
              approval gate ── risky? ──> teacher says yes / no
                     │
                     ▼
              Mineflayer bot acts in the world, result goes back to the model
```

- `src/agent.js`: the loop. It sends the request and the tool list to Token Factory,
  runs the tool calls the model returns, and feeds the results back, for at most 6 steps.
- `src/tools.js`: the 9 tools (look around, inventory, come to a player, follow, go to,
  stop, dig, place, say) as JSON schemas, and their Mineflayer implementations.
- `src/approval.js`: the teacher approval gate.
- `src/panel.js` and `public/`: the teacher panel, a web page with the bot's camera in
  full screen, a command bar, the agent's last steps and the approval prompt.

Token Factory is called directly through its OpenAI-compatible API
(`https://api.tokenfactory.nebius.com/v1/`), with no third-party router.

## Run it

Requirements: Node.js 22 or newer, a Nebius Token Factory API key, a Minecraft Java
server (a local one is provided) and Minecraft Java Edition to join it.

```bash
npm install
cp .env.example .env        # then put your key in NEBIUS_API_KEY and your name in TEACHER
docker compose up -d        # local Paper 1.21.4 server, offline mode, peaceful
npm start
```

Open the teacher panel at http://localhost:3000: you see what the bot sees and can
give it orders from the command bar. Students can also join `localhost` from
Minecraft 1.21.4 and type in the chat:

```
agent come to me
agent what do you see around you?
agent cut 3 oak logs        <- the teacher is asked to approve
```

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `NEBIUS_API_KEY` | (required) | Token Factory API key |
| `NEBIUS_MODEL` | `meta-llama/Meta-Llama-3.1-8B-Instruct-fast` | Any Token Factory model with function calling |
| `MC_HOST`, `MC_PORT` | `localhost`, `25565` | Minecraft server |
| `MC_USERNAME`, `MC_AUTH` | `SchoolAgent`, `offline` | Bot account (`microsoft` for online servers) |
| `TEACHER` | empty | Player who approves risky actions; empty means free play |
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
