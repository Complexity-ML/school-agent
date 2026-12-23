import type { CardLive, RunEntry } from "./collab";
import type { CardInstance } from "./types/generated/CardInstance";
import type { Zone } from "./types/generated/Zone";
import type { Wire } from "./types/generated/Wire";

export function zoneActivity(zone: Zone, cards: CardInstance[], live: Record<string, unknown>, runs: Record<string,RunEntry>) {
  const members = cards.filter(c=>c.zoneId === zone.id);
  const traces = members.map(c=>live["card:"+c.id] as CardLive | undefined)
    .filter((trace):trace is CardLive=>!!trace).sort((a,b)=>b.at-a.at);
  const waiting = traces.filter(t=>t.status==="waiting" && runs[t.runId]?.status==="running").length;
  const errors = traces.filter(t=>["error","incident"].includes(t.status)).length;
  const running = Object.values(runs).filter(r=>r.status==="running" && (r.zoneIds?.includes(zone.id) || r.zoneId===zone.id)).length;
  const state = waiting ? waiting+" en attente" : errors ? errors+" en erreur" : running ? "Flux en cours" :
    zone.paused ? "En pause" : zone.listenTo && zone.entryCard ? "À l’écoute" : traces.length ? "Dernière activité" : "Prête";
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
    const label=role==="trigger" ? "Entrées" : role==="output" ? "Sorties" : "Traitement";
    const color=role==="trigger" ? "#EAF0FB" : role==="output" ? "#E7F4EF" : "#F1ECFB";
    const previous=groups.at(-1);
    if(previous && (previous.label===label || card.x-previous.right<60)) {
      previous.cards.push(card);
      previous.right=card.x+210;
      if(previous.label!==label) previous.label="Activité";
    } else {
      groups.push({label,color,cards:[card],right:card.x+210});
    }
  }
  return groups;
}
