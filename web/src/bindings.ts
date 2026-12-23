import type { CanvasDoc, WireLive } from "./collab";
import type { CardInstance } from "./types/generated/CardInstance";

/** Données d'essai envoyées par un déclencheur quand on clique sur « Exécuter ». */
export function payloadOf(card: CardInstance): unknown {
  const raw = card.config.payload;
  if (typeof raw === "string" && raw.trim()) return JSON.parse(raw);
  return {};
}

// Le sélecteur propose les chemins observés, jamais une valeur figée.
export function suggestions(cd: CanvasDoc, card: CardInstance) {
  const paths = new Map<string, string>();
  function visit(base: string, value: unknown, label = base, depth = 0) {
    if (paths.size >= 160 || depth > 7) return;
    paths.set(base, label);
    if (!value || typeof value !== "object") return;
    for (const [k,v] of Object.entries(value).slice(0, 40)) {
      if (!k || /[.{}]/.test(k)) continue;
      visit(base + "." + k, v, label + "." + k, depth+1);
    }
  }
  const wires = [...cd.wires.values()];
  const seen = new Set<string>();
  function scan(id: string) {
    if (seen.has(id)) return;
    seen.add(id);
    const c = cd.cards.get(id);
    if (!c) return;
    if (["manual","source_event"].includes(c.kind)) {
      let example: unknown;
      try { example = payloadOf(c); } catch { /* JSON en cours de saisie */ }
      visit("event", example);
      if (id === card.id) visit("input", example);
    }
    for (const w of wires.filter(w => w.target === id && w.targetPort !== "tools")) {
      const trace = cd.live.get("wire:" + w.id) as WireLive | undefined;
      const sample = trace?.sample;
      const source = cd.cards.get(w.source);
      const base = "cards." + w.source + "." + w.sourcePort;
      const label = (source?.label ?? w.source) + " · " + w.sourcePort;
      const data = sample && typeof sample === "object" && "first" in sample && "count" in sample ? [sample.first] : sample;
      if (id === card.id) visit("input", data);
      visit(base, data, label);
      for(const field of trace?.fields ?? []) {
        if(paths.size >= 160) break;
        if(id === card.id) visit("input."+field,undefined);
        if(source && ["manual","source_event"].includes(source.kind) && !source.config.input_path) visit("event."+field,undefined);
        visit(base+"."+field,undefined,label+"."+field);
      }
      scan(w.source);
    }
  }
  visit("input", undefined);
  visit("event", undefined);
  scan(card.id);
  return [...paths];
}
