# School Agent

**Learn how AI agents work by building one, inside Minecraft.** Students wire cards on a canvas to program a
Minecraft bot, then hand some of those cards to an AI agent as tools and watch, live, what it decides to do.

Built for the [Nebius AI Builder Hackathon](https://nebiusaibuilderhackathon.devpost.com/). The agent runs on
**Nebius Token Factory** with **NVIDIA Nemotron**.

## What it does

Every decision lives in School Agent, on a card you can read and edit. The bot is a connector: it joins the Minecraft
server on its port, reports what it senses, and plays what the cards say.

| Level | Who decides | Example |
| --- | --- | --- |
| **Action cards** | The student. No model, no tokens, fully predictable | Cut 8 logs, craft a pickaxe, build a house |
| **Strategy cards** | The student. The bot watches the rule all the time and reacts at once | When `zombies >= 3 and blocks >= 4`, play `pillar, fight, rest` |
| **Agent card** | The model, using only the cards wired to it | Reads why the bot died, then writes a better strategy |

### Bot or agent: what is the difference?

| | Bot with cards | Agent |
| --- | --- | --- |
| What it does | Follows the rules it was given | Works out what to do from a goal |
| When something new happens | Does nothing special: no card covers it | Reads the situation and picks another tool |
| Speed and cost | A fraction of a second, 0 tokens | A few seconds and some tokens for each decision |
| Best for | Known, repeated or urgent work | Understanding a failure, planning, adapting |

A plan can hold as many strategies as it needs. Each one applies everywhere or only in its zone, because the danger is
not the same in a forest and at the bottom of a mine.

They work best together. The cards handle the fight itself, because a zombie does not wait for a model. After a death or
a hard fight, the **Strategist agent** goal reads the last fights and arms a new strategy, written with the same rules
and moves as the student's cards. It cannot run code, and the student's cards always come first.

The proven combos live in one file, [`combos.jsonl`](crates/school-agent-core/wiki/combos.jsonl): when to play each one,
its moves (climb a pillar, dig in, shoot the bow, raise the shield...), what it needs and why it works. The student drops
them on the canvas as cards they can edit, and the agent looks them up with its **Combo wiki** tool. To add a combo, add a line.

- **Ready-made goals**, sorted by zone: strategy, wood, tools, house, food, iron, gold, diamonds. Drop one on the canvas and it arrives wired, in its own zone.
- **Sensors in every card**: health, hunger, night, nearby monsters. Any condition can read them.
- **Live cameras**: first person and behind the bot, in the browser, with its health, hunger and bag.
- **Shared canvas**: several people can edit the same plan at once.
- **MCP server**: an assistant such as Claude can read a plan and edit it, within the rights you grant.
- English (US) and French interface: account menu → Language.

## How it uses Nebius Token Factory and NVIDIA Nemotron

The Agent card is a tool-calling loop on Token Factory's OpenAI-compatible API, called directly at
`https://api.tokenfactory.nebius.com/v1/`. The default model is NVIDIA Nemotron 3.5 Super VL
(`nvidia/Nemotron-3.5-Super-VL`).

1. The student writes a goal and wires Minecraft cards to the agent's **Tools** port.
2. The bot sends Nemotron the goal and the JSON schemas of those cards, and of nothing else.
3. Nemotron picks a tool and its arguments. The bot runs it in the game and sends back what really happened, failures included.
4. This repeats until the goal is reached or a limit stops it.

The limits are enforced in code, not only in the prompt: tools that are not wired are refused, and each goal has a
maximum number of actions and a token budget. The loop is in [`bot/src/agent/agent.js`](bot/src/agent/agent.js) and
the provider settings in [`bot/src/agent/providers.js`](bot/src/agent/providers.js).

Token Factory lets a class use a large open model with one API key and no GPU to manage, and switching models is a
setting on the card.

## Setup

Everything is in this repository: the app, the bot and a ready-to-play Minecraft server. You only need
[Docker](https://docs.docker.com/get-docker/), and a [Nebius Token Factory](https://tokenfactory.nebius.com) API key for
the Agent card. Everything else works without a key. You do not need to own Minecraft: the cameras show the game in the
browser.

```bash
git clone https://github.com/Complexity-ML/school-agent.git
cd school-agent

# Optional, for the Agent card: put your key in bot/.env, NEBIUS_API_KEY=...
cp bot/.env.example bot/.env

# The app, the bot and the Minecraft server. Starting it means you accept the Minecraft EULA.
# The first build compiles the Rust server and takes several minutes.
docker compose up --build
```

Open <http://localhost:8080> and create an account. The key stays in `bot/.env`: the interface can neither show nor change it.

| Address | What is there |
| --- | --- |
| <http://localhost:8080> | School Agent: projects, canvas, runs |
| <http://localhost:3008> | Camera behind the bot |
| <http://localhost:3007> | The bot's own view |
| `localhost:25565` | The Minecraft server (Java Edition 1.21.4), to join the bot in the game |

To play on your own server, set `MC_HOST` and `MC_PORT` for the `bot` service in `docker-compose.yml`.

To work on the bot itself, run it outside Docker (Node.js 22 or later): see [`bot/README.md`](bot/README.md).

## Try it

**A plan without a model**

1. Create a project and drag the goal **Wood: 8 logs** from the palette onto the canvas.
2. Click **Run** and open the camera behind the bot.

**The agent**

1. Add a **Manual start**, an **Agent**, and a few Minecraft cards such as **Look around**, **Mine** and **Take shelter**.
2. Wire the start to the agent, and the top of each Minecraft card to the agent's **Tools** port.
3. Write a goal, set the maximum number of actions, and click **Run**. Each decision appears in the run as it happens.

## Fair play

The bot plays by a player's rules. The Minecraft server checks its speed, its reach and every block it breaks or places.

- It knows an ore only after seeing it in a straight line from its eyes. For the others it digs down to the right depth and mines a gallery. It finds out about water, lava and caves only once it has uncovered them, and reacts: it closes the hole, goes another way, or swims.
- The server provided here turns on Paper's anti-xray, so buried ores are never sent to the bot in the first place.
- The bot reports what the server really enforces, under `fairPlay` in its state: survival mode, no operator rights, buried ores hidden.

## How it is built

```
canvas (React)  ->  server (Rust, Temporal)  --MCP-->  bot (Node.js, Mineflayer)  ->  Minecraft
                                                         |
                                                         +-- Agent card  <->  Nemotron on Nebius Token Factory
```

| Part | Role |
| --- | --- |
| [`web/`](web) | React canvas, shared live between users with Yjs |
| [`crates/school-agent-core`](crates/school-agent-core) | Rust: card catalog, typed wires, execution plan |
| [`crates/school-agent-server`](crates/school-agent-server) | Rust: API, accounts, runs on Temporal, MCP server |
| [`bot/`](bot) | Node.js: the Minecraft bot, its tools, sensors and reflexes, and the agent loop |

## Tests

```bash
cargo test --workspace
(cd bot && npm test)
(cd web && npm install && npm test)
```

GitHub Actions runs them on every push.

## License

[MIT](LICENSE)

School Agent is not affiliated with Mojang or Microsoft.
