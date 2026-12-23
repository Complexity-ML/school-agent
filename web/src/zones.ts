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

type Box = { x: number; y: number; width: number; height: number };
const GAP = 40;
const hit = (a: Box, b: Box) => a.x < b.x + b.width + GAP && b.x < a.x + a.width + GAP && a.y < b.y + b.height + GAP && b.y < a.y + a.height + GAP;

/** Place libre la plus proche de `box` : une nouvelle zone ne se pose jamais sur une autre. */
export function freeSpot(box: Box, taken: Box[]): Box {
  const xs = [box.x, ...taken.flatMap((b) => [b.x - box.width - GAP, b.x + b.width + GAP])];
  const ys = [box.y, ...taken.flatMap((b) => [b.y - box.height - GAP, b.y + b.height + GAP])];
  const spots = xs.flatMap((x) => ys.map((y) => ({ ...box, x, y }))).filter((s) => !taken.some((b) => hit(s, b)));
  const far = (s: Box) => Math.hypot(s.x - box.x, s.y - box.y);
  return spots.reduce((a, b) => (far(b) < far(a) ? b : a));
}

export const zoneAt = (zones: Iterable<Zone>, p: { x: number; y: number }) =>
  [...zones].find((z) => p.x >= z.x && p.x <= z.x + z.width && p.y >= z.y && p.y <= z.y + z.height);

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
