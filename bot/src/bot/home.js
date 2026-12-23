// Where the bot's house stands and how big it is, kept on disk so that a restart does not
// make the bot start a second house elsewhere. `built` is the size last finished.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class HomeStore {
  constructor(file) {
    this.file = file;
    this.home = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  }

  get() {
    return this.home;
  }

  set(home) {
    this.home = home;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(home, null, 2));
  }
}

// What the cards see: 0 until a house is finished, so a rule like `input.home.width < 5` holds.
export function homeState(home) {
  const built = home?.built;
  return { width: built?.width ?? 0, depth: built?.depth ?? 0, height: built?.height ?? 0 };
}

// True for a block of the house itself (foundation, walls, roof): the pathfinder must never
// dig one, so the only way in is the door.
export function inHomeShell(home, p) {
  if (!home) return false;
  const { origin, width, depth, height } = home;
  return (
    p.x >= origin.x && p.x < origin.x + width &&
    p.z >= origin.z && p.z < origin.z + depth &&
    p.y >= origin.y - 1 && p.y <= origin.y + height
  );
}
