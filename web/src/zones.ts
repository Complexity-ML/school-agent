import { toast } from "sonner";
import type { CanvasDoc, CardLive, RunEntry } from "./collab";
import type { CardInstance } from "./types/generated/CardInstance";
import type { Zone } from "./types/generated/Zone";
import type { Wire } from "./types/generated/Wire";
import { t } from "@/i18n";

/** Supprime la zone et ses cartes ; la notification permet de revenir en arrière. */
export function deleteZone(cd: CanvasDoc, id: string) {
  const label = cd.zones.get(id)?.label ?? "";
  const { cards, restore } = cd.removeZone(id);
  toast(t("Zone « {0} » supprimée, cartes comprises ({1})", t(label), cards), { duration: 10000, action: { label: t("Rétablir"), onClick: restore } });
}

export function zoneActivity(zone: Zone, cards: CardInstance[], live: Record<string, unknown>, runs: Record<string,RunEntry>) {
  const members = cards.filter(c=>c.zoneId === zone.id);
  const traces = members.map(c=>live["card:"+c.id] as CardLive | undefined)
    .filter((trace):trace is CardLive=>!!trace).sort((a,b)=>b.at-a.at);
  const waiting = traces.filter(t=>t.status==="waiting" && runs[t.runId]?.status==="running").length;
  const errors = traces.filter(t=>["error","incident"].includes(t.status)).length;
  const running = Object.values(runs).filter(r=>r.status==="running" && (r.zoneIds?.includes(zone.id) || r.zoneId===zone.id)).length;
  const state = waiting ? t("{0} en attente", waiting) : errors ? t("{0} en erreur", errors) : running ? t("Flux en cours") :
    zone.paused ? t("En pause") : zone.listenTo && zone.entryCard ? t("À l’écoute") : traces.length ? t("Dernière activité") : t("Prête");
  return {members, waiting, errors, running, state, last:traces[0]};
}
export type ZoneActivity = ReturnType<typeof zoneActivity>;

// Les abonnements sont dessinés en pointillé. Seul le serveur décide si l'événement passe.
export function subscriptions(zones: Zone[], cards: CardInstance[], wires: Wire[]): Wire[] {
  return zones.flatMap(z=>{
    if (z.paused || !z.listenTo || !z.entryCard || wires.some(w=>w.target===z.entryCard)) return [];
    if (!cards.some(c=>c.id===z.listenTo) || !cards.some(c=>c.id===z.entryCard && c.zoneId===z.id)) return [];
    return [{id:"listen:"+z.id,source:z.listenTo,sourcePort:"out",target:z.entryCard,targetPort:"in"}];
  });
}

// Les bandes verticales évitent que deux zones se recouvrent si les rôles sont mélangés.
export function groupColumns(cards: CardInstance[], family: (kind:string)=>string | undefined) {
  const groups: {label:string; color:string; cards:CardInstance[]; right:number}[] = [];
  for(const card of [...cards].sort((a,b)=>a.x-b.x)) {
    const role=family(card.kind);
    const label=role==="trigger" ? t("Entrées") : role==="output" ? t("Sorties") : t("Traitement");
    const color=role==="trigger" ? "#EAF0FB" : role==="output" ? "#E7F4EF" : "#F1ECFB";
    const previous=groups.at(-1);
    if(previous && (previous.label===label || card.x-previous.right<60)) {
      previous.cards.push(card);
      previous.right=card.x+210;
      if(previous.label!==label) previous.label=t("Activité");
    } else {
      groups.push({label,color,cards:[card],right:card.x+210});
    }
  }
  return groups;
}

export type Box = { x: number; y: number; width: number; height: number };
/** Place que prend une carte sur le canevas. */
export const CARD = { width: 210, height: 110 };
type Point = { x: number; y: number };
/** Cadre tracé d'un coin à l'autre, dans n'importe quel sens. */
export const boxFrom = (a: Point, b: Point): Box => ({
  x: Math.round(Math.min(a.x, b.x)),
  y: Math.round(Math.min(a.y, b.y)),
  width: Math.round(Math.abs(a.x - b.x)),
  height: Math.round(Math.abs(a.y - b.y)),
});

export const contains = (z: Box, p: Point) => p.x >= z.x && p.x <= z.x + z.width && p.y >= z.y && p.y <= z.y + z.height;
/** Zone sous ce point ; la plus petite si plusieurs se superposent. */
export const zoneAt = (zones: Iterable<Zone>, p: Point) =>
  [...zones].filter((z) => contains(z, p)).sort((a, b) => a.width * a.height - b.width * b.height)[0];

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

// Quota d'un objectif : une carte Condition « input.… < N » (ex. bûches < 8).
// Le compteur de la carte change N dans la règle, et dans le libellé qui le cite.
const QUOTA = /^\s*(input\.[\w.]+)\s*<\s*(\d+)\s*$/;
export function cardQuota(card: CardInstance) {
  const m = card.kind === "condition" && String(card.config?.rule ?? "").match(QUOTA);
  return m ? { card, path: m[1], value: Number(m[2]) } : undefined;
}

/** Nouvelles valeurs pour passer le quota à `value` : règle et libellé de la Condition, et pour la maison
 *  (`input.home.width < N`) la largeur et la profondeur de la carte « Construire / agrandir la maison ». */
export function quotaPatch(quota: NonNullable<ReturnType<typeof cardQuota>>, value: number, cards: CardInstance[] = []) {
  const home = quota.path === "input.home.width";
  const n = home ? Math.max(3, Math.min(15, Math.round(value))) : Math.max(1, Math.min(999, Math.round(value)));
  const swap = (text: string) => text.replace(new RegExp(`\\b${quota.value}\\b`, "g"), String(n));
  const builds = home ? cards.filter((c) => c.zoneId === quota.card.zoneId && c.kind === "mc_build_home") : [];
  return {
    card: { label: swap(quota.card.label), config: { ...quota.card.config, rule: `${quota.path} < ${n}` } },
    others: builds.map((c) => ({ id: c.id, change: { config: { ...c.config, width: n, depth: n } } })),
  };
}
