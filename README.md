# School Agent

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

Token Factory is called directly through its OpenAI-compatible API
(`https://api.tokenfactory.nebius.com/v1/`), with no third-party router.

## Run it

Requirements: Node.js 22 or newer, a Nebius Token Factory API key, a Minecraft Java
server (a local one is provided) and Minecraft Java Edition to join it.

```bash
npm install
cp .env.example .env        # then put your key in NEBIUS_API_KEY and your name in TEACHER
docker compose up -d        # local Paper 1.21.11 server, offline mode, peaceful
npm start
```

Join `localhost` from Minecraft 1.21.11 and type in the chat:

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

## Tests

```bash
npm test
```

The tests replace Token Factory with a scripted client, so they run without a key or a server.

## License

[MIT](LICENSE)
