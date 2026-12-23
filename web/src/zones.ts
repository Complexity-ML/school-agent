import type { CardLive, RunEntry } from "./collab";
import type { CardInstance } from "./types/generated/CardInstance";
import type { Zone } from "./types/generated/Zone";
import type { Wire } from "./types/generated/Wire";
import { t } from "@/i18n";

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

// Quota d'une zone d'objectif : la première Condition « input.… < N » de la zone (ex. bûches < 8).
// Le compteur de la zone change N dans la règle, et dans les libellés qui le citent.
const QUOTA = /^\s*(input\.[\w.]+)\s*<\s*(\d+)\s*$/;
export function zoneQuota(zone: Zone, cards: CardInstance[]) {
  for (const card of cards) {
    if (card.zoneId !== zone.id || card.kind !== "condition") continue;
    const m = String(card.config?.rule ?? "").match(QUOTA);
    if (m) return { card, path: m[1], value: Number(m[2]) };
  }
  return undefined;
}

/** Nouvelles valeurs pour passer le quota à `value` : règle de la Condition, libellés, et pour la maison
 *  (`input.home.width < N`) la largeur et la profondeur de la carte « Construire / agrandir la maison ». */
export function quotaPatch(zone: Zone, quota: NonNullable<ReturnType<typeof zoneQuota>>, value: number, cards: CardInstance[] = []) {
  const home = quota.path === "input.home.width";
  const n = home ? Math.max(3, Math.min(15, Math.round(value))) : Math.max(1, Math.min(999, Math.round(value)));
  const swap = (text: string) => text.replace(new RegExp(`\\b${quota.value}\\b`, "g"), String(n));
  const builds = home ? cards.filter((c) => c.zoneId === zone.id && c.kind === "mc_build_home") : [];
  return {
    card: { label: swap(quota.card.label), config: { ...quota.card.config, rule: `${quota.path} < ${n}` } },
    zone: { label: swap(zone.label) },
    others: builds.map((c) => ({ id: c.id, change: { config: { ...c.config, width: n, depth: n } } })),
  };
}
