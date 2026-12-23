// The camera behind the bot: it turns gently instead of jumping to the other side, and comes closer
// or rises when leaves or a wall would hide the bot.
const HEAD = 1.6; // height of the point it looks at, above the feet
const FAR = 4;
const CLOSE_ENOUGH = 2.2; // a view this open is good: no need to look for another one
const MARGIN = 0.4; // kept between the camera and what stops it
const HEIGHTS = [0.25, 0.7, 1.15]; // angles above the horizon, from the preferred one to the highest
const TURN = 0.15; // share of the remaining turn made at each step

// The short way round, from one angle to another.
export function turnBetween(from, to) {
  const turn = (to - from) % (2 * Math.PI);
  return ((2 * turn) % (2 * Math.PI)) - turn;
}

// How far the camera can go from the head in this direction before a block hides the bot.
export function roomBehind(bot, yaw, up) {
  const head = bot.entity.position.offset(0, HEAD, 0);
  const flat = Math.cos(up);
  for (let d = MARGIN; d <= FAR + MARGIN; d += 0.2) {
    const block = bot.blockAt(head.offset(Math.sin(yaw) * flat * d, Math.sin(up) * d, Math.cos(yaw) * flat * d), false);
    if (block?.boundingBox === "block") return Math.max(0, d - MARGIN);
  }
  return FAR;
}

// Called at a steady pace; returns where the camera stands around the bot's head.
export function followCamera(bot) {
  let yaw = null;
  return () => {
    yaw = yaw === null ? bot.entity.yaw : yaw + turnBetween(yaw, bot.entity.yaw) * TURN;
    const views = HEIGHTS.map((height) => ({ up: height, distance: roomBehind(bot, yaw, height) }));
    const best = views.find((v) => v.distance >= CLOSE_ENOUGH) ?? views.reduce((a, b) => (b.distance > a.distance ? b : a));
    return { yaw, ...best };
  };
}
