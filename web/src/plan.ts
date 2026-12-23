// Géométrie des zones et fils du plan : fonctions pures, testées par `npm test`.
import type { Wire } from "./types/generated/Wire";

export type Box = { x: number; y: number; width: number; height: number };
/** Place que prend une carte sur le canevas. */
export const CARD = { width: 210, height: 110 };
export type Point = { x: number; y: number };
/** Cadre tracé d'un coin à l'autre, dans n'importe quel sens. */
export const boxFrom = (a: Point, b: Point): Box => ({
  x: Math.round(Math.min(a.x, b.x)),
  y: Math.round(Math.min(a.y, b.y)),
  width: Math.round(Math.abs(a.x - b.x)),
  height: Math.round(Math.abs(a.y - b.y)),
});

export const contains = (z: Box, p: Point) => p.x >= z.x && p.x <= z.x + z.width && p.y >= z.y && p.y <= z.y + z.height;
/** Écart minimal entre deux zones. */
const GAP = 40;
const hit = (a: Box, b: Box) => a.x < b.x + b.width + GAP && b.x < a.x + a.width + GAP && a.y < b.y + b.height + GAP && b.y < a.y + a.height + GAP;

/** Fait de la place autour de `anchor`, qui ne bouge pas : ce qui le touche s'écarte, du côté où il est,
 *  et pousse à son tour ses voisins. Renvoie les déplacements. Même règle côté serveur : canvas_edit.rs, `make_room`. */
export function makeRoom(anchor: Box, others: (Box & { id: string })[]) {
  const middle = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  const c = middle(anchor);
  const away = (b: Box) => Math.hypot(middle(b).x - c.x, middle(b).y - c.y);
  const settled = [anchor];
  const moves = new Map<string, { dx: number; dy: number }>();
  for (const o of [...others].sort((a, b) => away(a) - away(b))) {
    const right = middle(o).x >= c.x;
    const below = middle(o).y >= c.y;
    const box = { ...o };
    for (let s; (s = settled.find((s) => hit(s, box))); ) {
      const dx = right ? s.x + s.width + GAP - box.x : s.x - GAP - box.width - box.x;
      const dy = below ? s.y + s.height + GAP - box.y : s.y - GAP - box.height - box.y;
      if (Math.abs(dx) <= Math.abs(dy)) box.x += dx;
      else box.y += dy;
    }
    settled.push(box);
    if (box.x !== o.x || box.y !== o.y) moves.set(o.id, { dx: box.x - o.x, dy: box.y - o.y });
  }
  return moves;
}

/** Fils à recoudre quand la carte `id` disparaît, comme dans n8n : ce qui menait à elle mène à sa suite
 *  (la sortie « non » d'une Condition, sinon toutes). Les fils d'outils d'un agent ne se recousent pas. */
export function joins(wires: Wire[], id: string): Omit<Wire, "id">[] {
  const into = wires.filter((w) => w.target === id && w.targetPort === "in");
  const from = wires.filter((w) => w.source === id && w.targetPort === "in");
  const no = from.filter((w) => w.sourcePort === "no");
  return into
    .flatMap((a) => (no.length ? no : from).map((b) => ({ source: a.source, sourcePort: a.sourcePort, target: b.target, targetPort: b.targetPort })))
    .filter((n) => n.source !== n.target && n.target !== id && !wires.some((w) => w.source === n.source && w.sourcePort === n.sourcePort && w.target === n.target));
}

/** Ping du plan : part des cartes `starts`, suit les fils et renvoie ce qui répond, dans l'ordre.
 *  Un outil répond quand son agent est atteint. Même règle côté serveur : school-agent-core/src/ping.rs. */
export function ping(wires: Pick<Wire, "source" | "target" | "targetPort">[], starts: string[]): Set<string> {
  const reached = new Set(starts);
  for (const id of reached)
    for (const w of wires) {
      if (w.targetPort === "tools") {
        if (w.target === id) reached.add(w.source);
      } else if (w.source === id) reached.add(w.target);
    }
  return reached;
}
