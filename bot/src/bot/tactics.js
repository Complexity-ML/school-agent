// The moves of a tactic, played one after the other: the bot's body, no choice of its own. What to
// play and when comes from School Agent (strategy.js).
import pathfinderPkg from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { climbTo } from "./seek.js";
import { ceiling, headUnderWater, surface, wayToAir } from "./breath.js";
import { stepUp } from "./climb.js";
import { isA } from "./families.js";
import { aim, climbs, inSight, reaches, recoverMs, towerHeight } from "./fight.js";
import { onSite } from "./home.js";
import { hunt } from "./hunt.js";
import { occupies, placeAt } from "./place.js";
import { center } from "./shaft.js";
import {
  BUILDING,
  DANGER_DISTANCE,
  HEALS_FROM,
  SENSORS,
  bestFood,
  bestWeapon,
  canGoOut,
  digBlock,
  eat,
  equipFor,
  hostilesNear,
  sensors,
  shieldOf,
  sleep,
  travel,
  wantsToEat,
} from "./survival.js";

const { goals } = pathfinderPkg;
const MAX_MS = 3 * 60 * 1000; // one tactic, all moves together
const MAX_TACTICS = 4; // in a row, when the situation changes
const RECOVERED = 18; // health at which it stops resting
const USELESS_REST = 10; // seconds
const DIG_IN_MS = 4000;
const BESIEGED = 7;
const SHORE = 16;
const EDGE = 3;
const TRIES = 6;
const CHARGE_MS = 3000;
const DRAW_MS = 1100; // a bow fully drawn
const SHOT_RANGE = 30;
const TOO_CLOSE = 4; // the sword does better
const STRIKE_MS = 250; // shield down, the time of a blow
const ARM = 4; // from the eyes to the underside of a block it can mine
const DASH_FROM = 7;
const DASH_MS = 4000;
const CLIMB_ROOM = 6; // a zombie walks four blocks during the climb, and one blow brings the bot down

// Which way to run from `foe`: the most directly away of the eight where the next two blocks are free,
// with ground no more than two below. `step`: one block to jump on. Null: surrounded by walls.
export function escape(from, foe, blockAt) {
  const away = Math.atan2(from.z - foe.z, from.x - foe.x);
  const solid = (p) => blockAt(p)?.boundingBox === "block";
  const wet = (p) => /water|lava/.test(blockAt(p)?.name ?? "");
  for (const turn of [0, 1, -1, 2, -2, 3, -3]) {
    const angle = away + (turn * Math.PI) / 4;
    const x = Math.cos(angle);
    const z = Math.sin(angle);
    let floor = Math.floor(from.y);
    let step = false;
    const passes = [1, 2].every((d) => {
      const cell = new Vec3(Math.floor(from.x + x * d), floor, Math.floor(from.z + z * d));
      if (solid(cell)) {
        if (solid(cell.offset(0, 1, 0)) || solid(cell.offset(0, 2, 0))) return false;
        floor++;
        step ||= d === 1;
        return true;
      }
      if (solid(cell.offset(0, 1, 0)) || wet(cell)) return false;
      const drop = [1, 2, 3].find((down) => solid(cell.offset(0, -down, 0)) || wet(cell.offset(0, -down, 0)));
      if (!drop || wet(cell.offset(0, -drop, 0))) return false;
      floor -= drop - 1;
      return true;
    });
    if (passes) return { x, z, step };
  }
  return null;
}

export function makeTactics(bot, { strategies, shouldStop = () => false }) {
  const foesNear = (radius = DANGER_DISTANCE) => hostilesNear(bot, radius);
  const buildingBlock = () => BUILDING.find((b) => bot.inventory.items().some((i) => isA(i.name, b)));

  // What it looked like just before a death: the last health above zero, and who was there.
  let last = { health: 20, against: [] };
  const names = () => {
    const counts = {};
    for (const f of foesNear()) counts[f.name] = (counts[f.name] ?? 0) + 1;
    return Object.entries(counts).map(([name, n]) => `${name} x${n}`);
  };
  bot.on?.("health", () => {
    if (bot.health > 0) last = { health: Math.round(bot.health), against: names() };
  });
  bot.on?.("death", () => strategies.died({ healthBefore: last.health, against: last.against }));

  // ---- one play: what it built, and how it stands
  // stance: the move that keeps being held while it fights or rests (a pillar climbed again, a wall closed).
  function newPlay(strategy) {
    const until = Date.now() + MAX_MS;
    const deaths = strategies.deaths;
    const play = { placed: [], from: null, hole: null, stance: null };
    play.dead = () => strategies.deaths > deaths;
    play.over = () => shouldStop() || play.dead() || Date.now() > until || play.replaced();
    // Another strategy takes over when it comes first, or when this one's rule no longer holds.
    play.replaced = () => {
      const seen = sensors(bot);
      const next = strategies.match(seen);
      return Boolean(next && next !== strategy && (strategies.before(next, strategy) || !strategies.holds(strategy, seen)));
    };
    return play;
  }

  // Two blocks of its own under the feet at least: on one, a zombie still reaches it.
  const onPillar = (play) => {
    const feet = bot.entity.position.floored();
    return [1, 2].every((down) => play.placed.some((p) => p.equals(feet.offset(0, -down, 0))));
  };

  // Repeats `attempt` until `done`, a few times: a blow or a monster in the way can spoil one.
  async function insist(play, done, attempt, problem) {
    for (let i = 0; i < TRIES && !done(); i++) {
      if (play.over()) return;
      if (!buildingBlock()) throw new Error("no block to build with");
      await attempt();
      if (!done()) await sleep(200);
    }
    if (!done()) throw new Error(problem);
    bot.sheltered = true;
  }

  const moves = {
    // Away from the nearest monster, `distance` blocks. Round the water: swimming is slow.
    async flee(play, distance) {
      play.stance = null;
      const [foe] = foesNear(distance);
      if (!foe) return;
      if (foe.position.distanceTo(bot.entity.position) < DASH_FROM) await dash(foe, distance);
      const { movements } = bot.pathfinder;
      const usual = movements.liquidCost;
      movements.liquidCost = 40;
      try {
        await travel(bot, new goals.GoalInvert(new goals.GoalFollow(foe, distance)), "somewhere safe", 10000, { watch: false });
      } catch {
        // as far as it got
      } finally {
        movements.liquidCost = usual;
      }
    },

    // Three blocks up: it strikes the zombies from there and they cannot reach it.
    async pillar(play) {
      play.stance = "pillar";
      if (bot.entity.isInWater) await goAshore();
      await insist(
        play,
        () => onPillar(play),
        () => climbPillar(play),
        "no room for a pillar here",
      );
    },

    // Three blocks down and a lid. Walls instead where the ground does not allow it.
    async burrow(play) {
      play.stance = "walls";
      if (bot.entity.isInWater) await goAshore();
      if (onPillar(play)) await takeBack(play); // walls need the ground to lean on
      await insist(
        play,
        () => closed(play),
        async () => (await digIn(play)) || closeGaps(play),
        "I could not close my shelter",
      );
    },

    async walls(play) {
      play.stance = "walls";
      if (bot.entity.isInWater) await goAshore();
      await insist(
        play,
        () => closed(play),
        () => closeGaps(play),
        "I could not close my shelter",
      );
    },

    // Inside its finished house, door closed.
    async home(play) {
      play.stance = null;
      const house = bot.home?.();
      if (!house) throw new Error("my house is not finished");
      const door = new Vec3(house.origin.x + Math.floor(house.width / 2), house.origin.y, house.origin.z);
      const inside = door.offset(0, 0, Math.floor(house.depth / 2));
      await travel(bot, new goals.GoalBlock(inside.x, inside.y, inside.z), "the inside of my house", 90000, { watch: false });
      const leaf = bot.blockAt(door);
      if (leaf?.name.endsWith("_door") && leaf.getProperties?.().open) await bot.activateBlock(leaf);
      bot.sheltered = true;
    },

    // Until nothing is left around. The reflexes strike what is in reach; on the ground it also goes for it.
    async fight(play, seconds) {
      const end = Date.now() + seconds * 1000;
      while (foesNear().length && Date.now() < end && !play.over()) {
        const [foe] = foesNear();
        if (play.stance) await hold(play);
        else if (foe.name !== "creeper" && !reaches(bot, foe))
          await travel(bot, new goals.GoalFollow(foe, 2), `the ${foe.name}`, CHARGE_MS, { watch: false }).catch(() => {});
        await sleep(250);
      }
    },

    // Arrows at the nearest monster in sight, aimed ahead of it. Stops when one comes too close.
    async shoot(play, arrows) {
      const item = (name) => bot.inventory.items().find((i) => i.name === name);
      if (!item("bow") || !item("arrow")) throw new Error("I need a bow and arrows");
      const target = () => foesNear(SHOT_RANGE).find((f) => inSight(bot, f));
      for (let shot = 0; shot < arrows && item("arrow") && !play.over(); shot++) {
        const foe = target();
        if (!foe || foe.position.distanceTo(bot.entity.position) < TOO_CLOSE) return;
        const chest = () => foe.position.offset(0, foe.height * 0.6, 0);
        bot.placing = true; // both hands on the bow
        try {
          await bot.equip(item("bow"), "hand");
          const before = foe.position.clone();
          const started = Date.now();
          bot.activateItem();
          while (Date.now() - started < DRAW_MS) {
            await bot.lookAt(chest(), true);
            await sleep(50);
          }
          const eyes = bot.entity.position.offset(0, 1.52, 0);
          const pace = foe.position.minus(before).scaled(50 / (Date.now() - started)); // blocks a tick
          const straight = aim(eyes, chest());
          const ahead = straight && aim(eyes, chest().plus(pace.scaled(straight.ticks)));
          if (ahead) {
            await bot.look(ahead.yaw, ahead.pitch, true);
            await sleep(60); // the server knows where it looks before the arrow leaves
          }
        } finally {
          bot.deactivateItem();
          bot.placing = false;
        }
        await sleep(150);
      }
    },

    // Behind its shield, facing the nearest monster: arrows and blasts stop there. Lowered for a moment to
    // strike what is in reach, except a creeper.
    async shield(play, seconds) {
      const shield = shieldOf(bot);
      if (!shield) throw new Error("I have no shield");
      if (bot.inventory.slots?.[45]?.name !== "shield") await bot.equip(shield, "off-hand");
      const end = Date.now() + seconds * 1000;
      let struck = Date.now();
      let raised = false;
      try {
        while (Date.now() < end && !play.over()) {
          const [foe] = foesNear(16);
          if (!foe) return;
          if (foe.name !== "creeper" && reaches(bot, foe) && Date.now() - struck > recoverMs(bestWeapon(bot)) + STRIKE_MS) {
            bot.deactivateItem();
            raised = false;
            bot.placing = false; // the reflex strikes
            await sleep(STRIKE_MS);
            struck = Date.now();
            continue;
          }
          bot.placing = true;
          await bot.lookAt(foe.position.offset(0, foe.height * 0.8, 0), true);
          if (!raised) bot.activateItem(true);
          raised = true;
          await sleep(50);
        }
      } finally {
        bot.deactivateItem();
        bot.placing = false;
      }
    },

    // Until it is healed, the way is clear and the rule no longer holds. Hungry with nothing to eat, it
    // does not heal: a short stop only, it needs to go and find food.
    async rest(play, seconds, strategy) {
      const started = Date.now();
      const heals = () => bot.food >= HEALS_FROM || Boolean(bestFood(bot));
      const inTime = () => Date.now() - started < 1000 * (heals() || bot.health >= RECOVERED ? seconds : Math.min(seconds, USELESS_REST));
      const needed = () => {
        const s = sensors(bot);
        const besieged = onPillar(play) && foesNear(BESIEGED).length > 0;
        return besieged || strategies.holds(strategy, s) || !canGoOut(bot) || (s.health < RECOVERED && (heals() || s.enemyDistance < DANGER_DISTANCE));
      };
      while (needed() && inTime() && !play.over()) {
        await hold(play);
        await sleep(500);
      }
    },

    // As long as it is hungry and has something to eat.
    async eat(play) {
      while (wantsToEat(bot) && bestFood(bot) && !play.over()) await eat(bot);
    },

    // Meat, when it carries too little to heal.
    async hunt(play, count) {
      play.stance = null;
      if (bot.food < HEALS_FROM) await hunt(bot, count, play.over);
    },

    // Up to the air through open water.
    async swim(play, seconds) {
      play.stance = null;
      await Promise.race([surface(bot), sleep(seconds * 1000)]);
    },

    // Closed in under water: it mines what is over its head, standing on the ground (five times faster
    // than afloat), a block under its feet when the ceiling is out of reach.
    async dig_up(play, blocks) {
      play.stance = null;
      bot.pathfinder.setGoal(null);
      bot.diggingOut = true;
      const see = (p) => bot.blockAt(p);
      try {
        for (let dug = 0; dug < blocks && headUnderWater(bot) && !play.over();) {
          for (const key of ["forward", "jump", "sneak"]) bot.setControlState(key, false);
          for (let i = 0; i < 30 && !bot.entity.onGround; i++) await sleep(50);
          const eyes = bot.entity.position.offset(0, 1.62, 0);
          if (wayToAir(see, eyes.floored())) return; // open water up to the air: it swims
          const block = ceiling(see, eyes.floored());
          if (!block) return;
          if (block.position.y - eyes.y > ARM) await stepUp(bot, BUILDING);
          else {
            await digBlock(bot, block);
            dug++;
          }
        }
      } finally {
        bot.diggingOut = false;
      }
    },
  };

  // At a run at once, straight away from the monster: a creeper leaves no time to work out a path.
  async function dash(foe, distance) {
    bot.pathfinder.setGoal(null);
    bot.placing = true; // no blow meanwhile: it would turn the bot round
    const end = Date.now() + DASH_MS;
    try {
      while (Date.now() < end && bot.entities[foe.id] && foe.position.distanceTo(bot.entity.position) < distance) {
        const way = escape(bot.entity.position, foe.position, (p) => bot.blockAt(p));
        if (!way) return;
        await bot.look(Math.atan2(-way.x, -way.z), 0, true);
        for (const key of ["forward", "sprint"]) bot.setControlState(key, true);
        bot.setControlState("jump", way.step);
        await sleep(100);
      }
    } finally {
      for (const key of ["forward", "sprint", "jump"]) bot.setControlState(key, false);
      bot.placing = false;
    }
  }

  // Keeps the stance: blown walls are closed again, a bot pushed off its pillar climbs again.
  async function hold(play) {
    if (play.stance === "walls" && !closed(play)) await closeGaps(play);
    if (play.stance === "pillar" && !onPillar(play) && buildingBlock()) await climbPillar(play);
    if (!play.stance && !bot.sheltered && foesNear().length && !foesNear().some((f) => reaches(bot, f))) await moves.flee(play, DANGER_DISTANCE + 4);
  }

  // Out of the water, on the nearest dry ground.
  async function goAshore() {
    const open = (p) => bot.blockAt(p)?.boundingBox === "empty" && !bot.blockAt(p).liquid;
    const [shore] = bot
      .findBlocks({ matching: (b) => b.boundingBox === "block", maxDistance: SHORE, count: 4000 })
      .map((p) => p.offset(0, 1, 0))
      .filter((p) => open(p) && open(p.offset(0, 1, 0)));
    if (shore) await travel(bot, new goals.GoalBlock(shore.x, shore.y, shore.z), "the shore", 10000, { watch: false }).catch(() => {});
  }

  // The cells around those the bot stands in (feet and head), and a roof when a spider could climb in.
  function shelterCells() {
    const feet = bot.entity.position;
    const base = feet.floored();
    const mine = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (occupies(feet, base.offset(dx, 0, dz))) mine.push(base.offset(dx, 0, dz));
    const key = (p) => `${p.x},${p.z}`;
    const taken = new Set(mine.map(key));
    const spots = [];
    for (const cell of mine) {
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const side = cell.offset(dx, 0, dz);
        if (!taken.has(key(side)) && !spots.some((s) => s.equals(side))) spots.push(side, side.offset(0, 1, 0));
      }
      if (foesNear().some(climbs)) spots.push(cell.offset(0, 2, 0));
    }
    return spots;
  }
  const gaps = () => shelterCells().filter((pos) => bot.blockAt(pos)?.boundingBox !== "block");
  const closed = (play) => Boolean(play.hole) || !gaps().length;

  // `placed` collects the blocks put there, to take them back afterwards.
  async function closeGaps(play) {
    for (const pos of gaps()) {
      const block = buildingBlock();
      if (!block) break;
      try {
        await placeAt(bot, pos, block, false, true);
        play.placed.push(pos);
      } catch {
        // nothing to lean on there yet, or a monster in the way: the next pass tries again
      }
    }
  }

  // Three blocks down and one overhead: closed much sooner than walls, one block instead of eight. It
  // finds out what is below as it digs. False when the ground is too hard, hollow or wet.
  async function digIn(play) {
    const top = bot.entity.position.floored();
    if (onSite(bot.site?.(), top)) return false; // never through its own floor
    let left = DIG_IN_MS;
    bot.placing = true; // both hands on the hole: a blow would only slow it down
    try {
      await center(bot, top);
      for (let d = 1; d <= 3; d++) {
        const feet = top.offset(0, 1 - d, 0);
        const under = bot.blockAt(feet.offset(0, -1, 0));
        if (under?.boundingBox !== "block" || !under.diggable) return false;
        await equipFor(bot, under);
        if ((left -= bot.digTime(under)) < 0) return false;
        // Too late to hide: what stands at the edge would come down too.
        if (foesNear(EDGE).length) return false;
        play.from = top;
        await digBlock(bot, under);
        for (let i = 0; i < 20 && bot.entity.position.y > feet.y - 0.9; i++) await sleep(50);
        if (bot.entity.position.y < feet.y - 1.5 || bot.entity.isInWater) return false; // a cave, or water
      }
      const lid = top.offset(0, -1, 0);
      await placeAt(bot, lid, buildingBlock(), false, true);
      play.placed.push(lid);
      play.hole = top;
      return true;
    } catch {
      return false; // pushed aside: walls, or another try
    } finally {
      bot.placing = false;
    }
  }

  async function climbPillar(play) {
    const [foe] = foesNear(CLIMB_ROOM);
    if (foe) await dash(foe, CLIMB_ROOM + 3);
    const base = bot.entity.position.floored();
    await center(bot, base);
    for (let left = towerHeight((p) => bot.blockAt(p), base); left > 0; left--) {
      try {
        play.placed.push(await stepUp(bot, BUILDING));
      } catch {
        break; // pushed aside by a blow: the next try starts again
      }
    }
  }

  // The blocks it built with, last one first, and back up from its hole.
  async function takeBack(play) {
    bot.sheltered = false;
    for (const pos of play.placed.splice(0).reverse()) {
      const b = bot.blockAt(pos);
      if (b?.boundingBox === "block") await digBlock(bot, b).catch(() => {});
    }
    const top = play.from;
    play.hole = null;
    play.from = null;
    if (top) await climbTo(bot, top.y).catch(() => {});
  }

  async function playOne(strategy) {
    const play = newPlay(strategy);
    const started = Date.now();
    const healthBefore = Math.round(bot.health ?? 20);
    const against = names();
    let failed = null;
    strategies.current = strategy;
    try {
      for (const { name, amount } of strategy.steps) {
        if (play.over()) break;
        await moves[name](play, amount, strategy);
      }
    } catch (error) {
      failed = error.message;
    } finally {
      if (play.dead()) bot.sheltered = false;
      else await takeBack(play);
      strategies.current = null;
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    const healthAfter = Math.round(bot.health ?? 20);
    const still = strategies.holds(strategy, sensors(bot));
    strategies.ended(strategy, { seconds, healthBefore, healthAfter, against, failed, still, died: play.dead() });
    if (play.dead()) return { text: `I died playing "${strategy.moves}" against ${against.join(", ") || "no monster"}.`, died: true };
    return {
      text: `Strategy "${strategy.when}": ${strategy.moves}, ${seconds} s, health ${healthBefore} to ${healthAfter}${failed ? `; it failed (${failed})` : ""}.`,
    };
  }

  return {
    // Plays the strategy that applies, then the next one if the situation changed. Null: none applies.
    async play() {
      const told = [];
      while (told.length < MAX_TACTICS && !shouldStop()) {
        const strategy = strategies.match(sensors(bot));
        if (!strategy) break;
        const { text, died } = await playOne(strategy);
        told.push(text);
        if (died) break;
      }
      return told.length ? told.join(" ") : null;
    },

    report: () => JSON.stringify({ ...strategies.state(), fights: strategies.fights, sensors: sensors(bot), sensorNames: SENSORS }),
  };
}
