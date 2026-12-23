// Strategies: decided in School Agent, played here. The bot has none of its own: a card, or the agent,
// sends a rule and a tactic, and the bot watches the rule all the time to react at once.
//   when: "zombies >= 3 and blocks >= 4"      moves: "pillar, fight, rest"

// The moves a tactic is made of, with the French words that mean the same.
export const MOVES = {
  flee: { words: ["fuir", "reculer"], min: 4, max: 40, usual: 20 },
  pillar: { words: ["pilier"] },
  burrow: { words: ["terrier", "s'enterrer"] },
  walls: { words: ["murs"] },
  home: { words: ["maison", "rentrer"] },
  fight: { words: ["frapper", "se battre"], min: 5, max: 90, usual: 60 },
  shoot: { words: ["tirer"], min: 1, max: 20, usual: 5 },
  shield: { words: ["bouclier"], min: 2, max: 30, usual: 8 },
  rest: { words: ["repos", "récupérer"], min: 5, max: 120, usual: 120 },
  eat: { words: ["manger"] },
  hunt: { words: ["chasser"], min: 1, max: 10, usual: 4 },
  swim: { words: ["nager"], min: 3, max: 25, usual: 12 },
  dig_up: { words: ["miner vers le haut", "remonter"], min: 1, max: 20, usual: 8 },
};
const MAX_MOVES = 8;
const PER_AGENT = 6; // strategies the agent may keep: the oldest goes
const PAUSE_MS = 20000; // a tactic that failed leaves its place to the next one
const USELESS_MS = 60000; // it changed nothing: the work goes on meanwhile
const HARD_FIGHT = 8; // health lost from which a fight is worth thinking about
const KEPT = 10;

const nameOf = (word) => Object.keys(MOVES).find((name) => name === word || MOVES[name].words.includes(word));

export function parseMoves(text) {
  const parts = String(text ?? "")
    .toLowerCase()
    .split(/[,;\n]|->|→/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) throw new Error(`Write the moves of the tactic, for example "pillar, fight, rest". Moves: ${Object.keys(MOVES).join(", ")}.`);
  if (parts.length > MAX_MOVES) throw new Error(`A tactic has ${MAX_MOVES} moves at most.`);
  return parts.map((part) => {
    const [, word, number] = part.match(/^(.*?)\s*(\d+)?$/);
    const name = nameOf(word);
    if (!name) throw new Error(`I don't know the move "${word}". Moves: ${Object.keys(MOVES).join(", ")}.`);
    const { min, max, usual } = MOVES[name];
    return { name, amount: usual && Math.min(max, Math.max(min, Number(number ?? usual))) };
  });
}

const TESTS = {
  "==": (a, b) => a === b,
  "!=": (a, b) => a !== b,
  ">=": (a, b) => a >= b,
  "<=": (a, b) => a <= b,
  ">": (a, b) => a > b,
  "<": (a, b) => a < b,
};

// Comparisons joined by "and": `zombies >= 3 and health < 12`. Sensors may be written as in the
// Condition cards (input.sensors.zombies). `known`: the sensors of the bot.
export function parseWhen(text, known) {
  const sensor = (word) => word.replace(/^input\./, "").replace(/^sensors\./, "");
  const parts = String(text ?? "")
    .split(/\s+(?:and|et)\s+|&&/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) throw new Error('Write when to use the tactic, for example "zombies >= 3".');
  return parts.map((part) => {
    const [, left, op, right] = part.match(/^([\w.]+)\s*(==|!=|>=|<=|>|<)\s*"?([\w.-]+)"?$/) ?? [];
    if (!left) throw new Error(`I can't read "${part}": write a sensor, a comparison and a value, for example "zombies >= 3".`);
    const name = sensor(left);
    if (!known.includes(name)) throw new Error(`I have no sensor "${name}". Sensors: ${known.join(", ")}.`);
    if (known.includes(sensor(right))) return { name, op, other: sensor(right) };
    return { name, op, value: right === "true" ? true : right === "false" ? false : Number.isNaN(Number(right)) ? right : Number(right) };
  });
}

// Air does not wait: such a strategy goes before all others and is never paused.
const forAir = (strategy) => strategy.tests.some((t) => t.name === "oxygen");

const holds = (tests, sensors) => tests.every(({ name, op, value, other }) => TESTS[op](sensors[name], other ? sensors[other] : value));

export class Strategies {
  constructor(known, now = Date.now) {
    this.known = known;
    this.now = now;
    this.plan = [];
    this.agent = [];
    this.fights = [];
    this.toReview = 0;
    this.deaths = 0;
    this.current = null;
    this.zone = null; // the zone of the plan the bot is working in
  }

  read({ when, moves, where }, from) {
    const steps = parseMoves(moves);
    return {
      when: String(when).trim(),
      moves: steps.map((m) => (m.amount && m.amount !== MOVES[m.name].usual ? `${m.name} ${m.amount}` : m.name)).join(", "),
      from,
      zone: where === "zone" ? this.zone : null,
      tests: parseWhen(when, this.known),
      steps,
      armedAt: this.now(),
      pausedUntil: 0,
      used: 0,
    };
  }

  // Arms a strategy: at once, until its card leaves the plan. A card is armed again at every cycle:
  // those that missed a whole one are gone from the plan. The same rule again replaces its tactic.
  arm(strategy, from = "plan") {
    const next = this.read(strategy, from);
    const list = this[from];
    const before = list.find((s) => s.when === next.when && s.zone === next.zone);
    if (!before) list.push(next);
    else {
      if (from === "plan") this.plan = list.filter((s) => s.armedAt >= before.armedAt);
      Object.assign(before, before.moves === next.moves ? { armedAt: next.armedAt } : next);
    }
    if (from === "agent") {
      if (list.length > PER_AGENT) list.shift();
      this.toReview = 0;
    }
    return before ?? next;
  }

  // In order of priority: air, then those of the zone, those of the whole plan, those of the agent.
  get all() {
    const own = this.plan.filter((s) => s.zone);
    const list = [...own, ...this.plan.filter((s) => !s.zone), ...this.agent];
    return [...list.filter(forAir), ...list.filter((s) => !forAir(s))];
  }

  // The first strategy whose rule holds. Those that just failed let the next ones try.
  match(sensors) {
    return this.all.find((s) => s.pausedUntil <= this.now() && (!s.zone || s.zone === this.zone) && holds(s.tests, sensors)) ?? null;
  }

  holds(strategy, sensors) {
    return holds(strategy.tests, sensors);
  }

  // Does the plan or the agent use this sensor?
  watches(sensor) {
    return this.all.some((s) => s.tests.some((t) => t.name === sensor || t.other === sensor));
  }

  // Does a come first in the plan?
  before(a, b) {
    return this.all.indexOf(a) < this.all.indexOf(b);
  }

  // How a tactic ended, for the next choice and for the agent.
  ended(strategy, { seconds, healthBefore, healthAfter, against, failed = null, died = false, still = false }) {
    strategy.used++;
    if (forAir(strategy)) strategy.pausedUntil = 0;
    else if (failed) strategy.pausedUntil = this.now() + PAUSE_MS;
    else if (still && healthAfter <= healthBefore) strategy.pausedUntil = this.now() + USELESS_MS;
    if (!died)
      this.note({
        when: strategy.when,
        moves: strategy.moves,
        from: strategy.from,
        against,
        seconds,
        healthBefore,
        healthAfter,
        result: failed ? `failed: ${failed}` : "survived",
      });
  }

  died({ healthBefore, against }) {
    this.deaths++;
    const { when = null, moves = null, from = null } = this.current ?? {};
    this.note({ when, moves, from, against, healthBefore, healthAfter: 0, result: "died" });
  }

  note(fight) {
    this.fights = [...this.fights, fight].slice(-KEPT);
    if (fight.result === "died" || fight.healthBefore - fight.healthAfter >= HARD_FIGHT) this.toReview++;
  }

  list() {
    return this.all.map(({ when, moves, from, zone, used }) => ({ when, moves, from, where: zone ? "zone" : "everywhere", used }));
  }

  state() {
    return { playing: this.current ? `${this.current.when} → ${this.current.moves}` : null, deaths: this.deaths, toReview: this.toReview, list: this.list() };
  }
}
