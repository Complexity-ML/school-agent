import { test } from "node:test";
import assert from "node:assert/strict";
import { boxFrom, joins, makeRoom, ping } from "../src/plan.ts";

let n = 0;
const wire = (source: string, sourcePort: string, target: string, targetPort = "in") => ({ id: `w${++n}`, source, sourcePort, target, targetPort });
// Horaire -> Observer -> Abri ? -> S'abriter -> Bois ? -> Miner -> Outils ?
const plan = () => [
  wire("tick", "out", "look"),
  wire("look", "out", "danger"),
  wire("danger", "yes", "hide"),
  wire("danger", "no", "wood"),
  wire("hide", "out", "wood"),
  wire("wood", "yes", "dig"),
  wire("wood", "no", "tools"),
  wire("dig", "out", "tools"),
];
type Wires = ReturnType<typeof plan>;
const remove = (wires: Wires, id: string): Wires => [...wires, ...joins(wires, id).map((w) => ({ ...w, id: `w${++n}` }))].filter((w) => w.source !== id && w.target !== id);
const reached = (wires: Wires) => {
  const seen = new Set(["tick"]);
  for (const id of seen) for (const w of wires) if (w.source === id) seen.add(w.target);
  return seen;
};

test("removing any card, in any order, keeps the rest of the plan reachable", () => {
  for (const order of [["danger", "hide"], ["hide", "danger"], ["wood", "dig"], ["dig", "wood"], ["look"], ["danger", "hide", "wood", "dig"], ["dig", "wood", "hide", "danger", "look"]]) {
    const left = order.reduce(remove, plan());
    assert.ok(reached(left).has("tools"), `after removing ${order.join(", ")}`);
    assert.ok(!left.some((w) => order.includes(w.source) || order.includes(w.target)), "no wire to a removed card");
  }
});

test("removing a condition goes on with its `no` side: its action does not run every time", () => {
  const left = remove(plan(), "wood");
  assert.ok(left.some((w) => w.source === "danger" && w.sourcePort === "no" && w.target === "tools"));
  assert.ok(!reached(left).has("dig"));
});

test("an agent's tool wires are not joined", () => {
  assert.deepEqual(joins([wire("a", "out", "tool"), wire("tool", "tool", "agent", "tools")], "tool"), []);
});

test("neighbours move away from a zone that is drawn, moved or grown; it stays put", () => {
  const zone = (id: string, x: number, y: number) => ({ id, x, y, width: 500, height: 260 });
  const anchor = boxFrom({ x: 700, y: 400 }, { x: 100, y: 100 });
  assert.deepEqual(anchor, { x: 100, y: 100, width: 600, height: 300 });
  const others = [zone("a", 0, 0), zone("b", 540, 0), zone("c", 1080, 0), zone("d", 300, 300), zone("far", 5000, 0)];
  const moves = makeRoom(anchor, others);
  const placed = [anchor, ...others.map((o) => ({ ...o, x: o.x + (moves.get(o.id)?.dx ?? 0), y: o.y + (moves.get(o.id)?.dy ?? 0) }))];
  for (const [i, a] of placed.entries())
    for (const b of placed.slice(i + 1)) assert.ok(a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height, "no overlap");
  assert.ok(!moves.has("far"), "what is far away does not move");
});

test("the ping stops where a wire is missing", () => {
  assert.equal(ping(plan(), ["tick"]).size, 7);
  assert.deepEqual([...ping(plan().filter((w) => w.source !== "look"), ["tick"])], ["tick", "look"]);
  assert.ok(ping([wire("tick", "out", "agent"), wire("tool", "tool", "agent", "tools")], ["tick"]).has("tool"));
});
