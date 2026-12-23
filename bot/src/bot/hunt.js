// Hunting for food: runs after the nearest animal and strikes without stopping, then picks up the meat.
import pathfinderPkg from "mineflayer-pathfinder";
import { isA } from "./families.js";
import { wander } from "./seek.js";
import { alarm, collectDrops, equipWeapon, waitFor } from "./survival.js";

const { goals } = pathfinderPkg;

const PREY = new Set(["cow", "pig", "sheep", "chicken", "rabbit", "mooshroom"]);
const BABY = 16; // metadata index: a young one drops nothing
const REACH = 3;
const SWORD_MS = 650; // the sword recovers between two hits
const CHASE_MS = 20000;
const LEGS = 3; // stretches walked per call when no animal is in sight

const meat = (bot) =>
  bot.inventory
    .items()
    .filter((i) => isA(i.name, "meat"))
    .reduce((n, i) => n + i.count, 0);

export function nearestPrey(bot, lost = new Set()) {
  const away = (e) => e.position.distanceTo(bot.entity.position);
  return Object.values(bot.entities)
    .filter((e) => PREY.has(e.name) && e.metadata?.[BABY] !== true && !lost.has(e.id))
    .sort((a, b) => away(a) - away(b))[0];
}

export async function hunt(bot, count, shouldStop = () => false) {
  let got = 0; // counted after each animal: the bot may eat some on the way
  const lost = new Set(); // done with: down, or out of reach (across water, down a hole...)
  let legs = 0;
  while (got < count && !shouldStop()) {
    const danger = alarm(bot);
    if (danger) return `Stopped hunting with ${got} meat: ${danger}.`;
    const prey = nearestPrey(bot, lost);
    if (!prey) {
      if (legs++ === LEGS) break;
      await wander(bot, "animals");
      continue;
    }
    const before = meat(bot);
    if (await chase(bot, prey, shouldStop)) {
      // At arm's length the meat often lands in the bot's hands by itself.
      if (!(await waitFor(bot.inventory, "updateSlot", () => meat(bot) > before, 700))) await collectDrops(bot, prey.position.floored());
      got += Math.max(0, meat(bot) - before);
    }
    lost.add(prey.id); // down, even if its body is still there, or out of reach
  }
  return got ? `Hunted ${got} meat.` : "I found no animal around yet: I will look further next time.";
}

// One run from the first step to the last hit. True when the animal is down.
async function chase(bot, prey, shouldStop) {
  bot.pathfinder.setGoal(new goals.GoalFollow(prey, 1), true);
  const started = Date.now();
  let struck = 0;
  let down = false;
  const onDead = (entity) => (down ||= entity.id === prey.id);
  bot.on("entityDead", onDead);
  try {
    while (!down && bot.entities[prey.id] && Date.now() - started < CHASE_MS && !shouldStop() && !alarm(bot)) {
      if (prey.position.distanceTo(bot.entity.position) <= REACH && Date.now() - struck >= SWORD_MS) {
        struck = Date.now();
        await equipWeapon(bot); // it may have been eating
        await bot.lookAt(prey.position.offset(0, prey.height * 0.7, 0), true);
        bot.attack(prey);
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return down || (struck > 0 && !bot.entities[prey.id]);
  } finally {
    bot.removeListener("entityDead", onDead);
    bot.pathfinder.setGoal(null);
  }
}
