// mineflayer-pathfinder's canOpenDoors only opens fence gates: a door, two blocks high,
// stays a wall to it, so the bot dug through the roof to get home. Here a wooden door
// becomes a way through: closed, its lower half is opened on the way (the pathfinder's
// "use" step, which opens both halves) and its upper half is free; open, it is free.
export function walkThroughDoors(movements) {
  const getBlock = movements.getBlock.bind(movements);
  movements.getBlock = (pos, dx, dy, dz) => {
    const b = getBlock(pos, dx, dy, dz);
    if (!isWoodenDoor(b)) return b; // an iron door needs redstone
    const { open, half } = b.getProperties();
    if (open || half === "upper") {
      b.safe = true;
      b.physical = false;
    } else {
      b.openable = true;
    }
    return b;
  };
}

// A door the bot walks through is closed behind it, as soon as it has stepped out of the
// doorway and while it is still within reach: a house left open lets the monsters in.
export const DOOR_CLEAR = 1; // half the doorway plus half the bot, and a little margin
export const DOOR_REACH = 4.5;

export function closeDoorsBehind(bot) {
  const passed = new Map(); // "x,y,z" -> position of a door the bot stood in
  let busy = false;
  const check = async () => {
    if (busy || !bot.entity) return;
    const feet = bot.blockAt(bot.entity.position.floored());
    if (isWoodenDoor(feet)) passed.set(feet.position.toString(), feet.position);
    for (const [key, at] of passed) {
      const distance = bot.entity.position.distanceTo(at.offset(0.5, 0, 0.5));
      if (distance < DOOR_CLEAR) continue; // still in the doorway
      passed.delete(key);
      const door = bot.blockAt(at);
      if (distance > DOOR_REACH || !isWoodenDoor(door) || !door.getProperties().open) continue;
      busy = true;
      try {
        await bot.activateBlock(door);
      } catch {
        // out of reach after all: leave it open
      } finally {
        busy = false;
      }
    }
  };
  bot.on("physicsTick", check);
  return () => bot.removeListener("physicsTick", check);
}

function isWoodenDoor(block) {
  return Boolean(block?.name?.endsWith("_door") && block.name !== "iron_door");
}
