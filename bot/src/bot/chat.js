// Game chat output. Minecraft kicks a player who sends many lines at once ("disconnect.spam"),
// so every message becomes one short line, and lines go out one at a time.
export function chatLine(text, max = 200) {
  const line = String(text).replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

// send: posts one line to the game. Keeps the latest `keep` lines when messages come faster than `intervalMs`.
export function makeChatter(send, { intervalMs = 1000, keep = 3 } = {}) {
  const queue = [];
  let timer = null;
  const flush = () => {
    const line = queue.shift();
    if (line === undefined) return (timer = null);
    send(line);
    timer = setTimeout(flush, intervalMs);
  };
  return (text) => {
    const line = chatLine(text);
    if (!line) return;
    queue.push(line);
    if (queue.length > keep) queue.splice(0, queue.length - keep);
    if (!timer) flush();
  };
}
