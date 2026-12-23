// What the bot holds, and whether its arm is swinging: drawn by the cameras.
import { iconOf } from "./vitals.js";

const SWING_MS = 400; // digging swings again before this: the arm does not stop in between

export function watchHand(bot) {
  let swungAt = 0;
  const swingArm = bot.swingArm;
  bot.swingArm = (...args) => {
    swungAt = Date.now();
    return swingArm(...args);
  };
  return () => ({
    icon: bot.heldItem ? iconOf(bot.heldItem.name, bot.version) : null,
    swinging: Date.now() - swungAt < SWING_MS,
  });
}
