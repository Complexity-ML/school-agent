// Document Yjs partagé d'un projet : trois maps (cartes, fils, zones) synchronisées
// avec le serveur Rust via le protocole y-websocket.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { wsBase } from "./api";
import { CARD, cardQuota, contains, joins, makeRoom, quotaPatch, zoneAt } from "./zones";
import type { CardInstance } from "./types/generated/CardInstance";
import type { Wire } from "./types/generated/Wire";
import type { Zone } from "./types/generated/Zone";
import type { BoundsState } from "./types/generated/BoundsState";

const CARD_MARGIN = 24;
const ZONE_HEAD = 50;
const cardCenter = (c: CardInstance) => ({ x: c.x + CARD.width / 2, y: c.y + 35 });

export type CardLive = { status: string; message: string; runId: string; at: number; sample?: unknown };
export type WireLive = { fields?: string[]; runId: string; at: number; items: number; count: number; sample?: unknown };
export type BoundsLive = {
  runId: string;
  at: number;
  tiers: string[];
  state: BoundsState;
  processed: number;
  remaining: number;
};
export type RunEntry = {
  status: string;
  message?: string;
  trigger: string;
  zoneId?: string | null;
  zoneIds?: string[];
  startedAt?: number;
  endedAt?: number;
  payload?: unknown;
};

export type Proposal = {
  id: string;
  trigger: string;
  payload: unknown;
  reason: string;
  proposedBy: string;
  status: "pending" | "approved" | "refused";
  runId?: string | null;
  at: number;
};

export type Peer = { clientId: number; name: string; color: string; cursor?: { x: number; y: number } };

const COLORS = ["#D9480F", "#0E7C86", "#6A3FC4", "#2457C5", "#0B7A5C", "#9A6406"];
const NAMES = ["Léa", "Karim", "Inès", "Hugo", "Nora", "Théo"];

function localUser() {
  const saved = localStorage.getItem("school-agent.user");
  if (saved) return JSON.parse(saved) as { name: string; color: string };
  const i = Math.floor(Math.random() * NAMES.length);
  const u = { name: NAMES[i], color: COLORS[i] };
  localStorage.setItem("school-agent.user", JSON.stringify(u));
  return u;
}

export class CanvasDoc {
  doc = new Y.Doc();
  cards = this.doc.getMap<CardInstance>("cards");
  wires = this.doc.getMap<Wire>("wires");
  zones = this.doc.getMap<Zone>("zones");
  /** Traces d'exécution écrites par le serveur : `card:<id>`, `wire:<id>`, `bounds:<id>`. */
  live = this.doc.getMap<unknown>("live");
  /** Exécutions du projet, par identifiant. */
  runs = this.doc.getMap<RunEntry>("runs");
  /** Exécutions proposées par un assistant (Claude, ChatGPT) via MCP, à valider ici. */
  proposals = this.doc.getMap<Proposal>("proposals");
  provider: WebsocketProvider;
  user = localUser();

  constructor(projectId: string) {
    this.provider = new WebsocketProvider(wsBase(), projectId, this.doc, { disableBc: true });
    this.provider.awareness.setLocalStateField("user", this.user);
  }

  destroy() {
    this.provider.destroy();
    this.doc.destroy();
  }

  transact(fn: () => void) {
    this.doc.transact(fn);
  }

  setCursor(cursor: { x: number; y: number } | null) {
    this.provider.awareness.setLocalStateField("cursor", cursor);
  }

  patchCard(id: string, patch: Partial<CardInstance>) {
    const c = this.cards.get(id);
    if (c) this.cards.set(id, { ...c, ...patch });
  }

  patchZone(id: string, patch: Partial<Zone>) {
    const z = this.zones.get(id);
    if (z) this.zones.set(id, { ...z, ...patch });
  }

  /** Change la quantité visée par une Condition (règle, libellé, et taille de la maison si c'est son quota). */
  setQuota(id: string, value: number) {
    const card = this.cards.get(id);
    const quota = card && cardQuota(card);
    if (!quota) return;
    const change = quotaPatch(quota, value, [...this.cards.values()]);
    this.transact(() => {
      this.patchCard(id, change.card);
      for (const o of change.others) this.patchCard(o.id, o.change);
    });
  }

  /** Supprime la carte. Le plan reste relié, comme dans n8n : ce qui menait à elle mène à sa suite
   *  (la sortie « non » d'une Condition). Renvoie les fils ainsi recousus. */
  removeCard(id: string): string[] {
    const added = joins([...this.wires.values()], id).map((w) => ({ ...w, id: `w${crypto.randomUUID().replaceAll("-", "")}` }));
    this.transact(() => {
      for (const w of added) this.wires.set(w.id, w);
      this.cards.delete(id);
      for (const z of this.zones.values()) {
        if (z.listenTo === id || z.entryCard === id) this.patchZone(z.id, {listenTo:"", entryCard:""});
      }
      for (const [wid, w] of this.wires) if (w.source === id || w.target === id) this.wires.delete(wid);
    });
    return added.map((w) => w.id);
  }

  /** Supprime une zone avec ses cartes et leurs fils. Renvoie de quoi tout remettre. */
  removeZone(id: string) {
    const zone = this.zones.get(id);
    const cards = [...this.cards.values()].filter((c) => c.zoneId === id);
    const ids = new Set(cards.map((c) => c.id));
    const wires = [...this.wires.values()].filter((w) => ids.has(w.source) || ids.has(w.target));
    const listeners = [...this.zones.values()].filter((z) => z.id !== id && ids.has(z.listenTo ?? ""));
    const joined: string[] = [];
    this.transact(() => {
      for (const c of cards) joined.push(...this.removeCard(c.id));
      this.zones.delete(id);
    });
    const restore = () =>
      this.transact(() => {
        for (const w of joined) this.wires.delete(w);
        if (zone) this.zones.set(id, zone);
        for (const c of cards) this.cards.set(c.id, c);
        // Un fil vers une carte supprimée entre-temps ne revient pas.
        for (const w of wires) if (this.cards.has(w.source) && this.cards.has(w.target)) this.wires.set(w.id, w);
        for (const { id: z, listenTo, entryCard } of listeners) this.patchZone(z, { listenTo, entryCard });
      });
    return { cards: cards.length, restore };
  }

  private moveTo(card: CardInstance, zoneId: string | undefined) {
    if (card.zoneId === zoneId) return;
    if (card.zoneId && this.zones.get(card.zoneId)?.entryCard === card.id) this.patchZone(card.zoneId, { entryCard: "" });
    this.patchCard(card.id, { zoneId });
  }

  /** Rattache la carte à la zone où elle se trouve ; le cadre s'agrandit pour la contenir en entier. */
  settleCard(id: string) {
    const card = this.cards.get(id);
    if (!card) return;
    const zone = zoneAt(this.zones.values(), cardCenter(card));
    this.moveTo(card, zone?.id);
    if (!zone) return;
    const x = Math.min(zone.x, card.x - CARD_MARGIN);
    const y = Math.min(zone.y, card.y - ZONE_HEAD);
    const right = Math.max(zone.x + zone.width, card.x + CARD.width + CARD_MARGIN);
    const bottom = Math.max(zone.y + zone.height, card.y + CARD.height + CARD_MARGIN);
    if (x === zone.x && y === zone.y && right === zone.x + zone.width && bottom === zone.y + zone.height) return;
    this.patchZone(zone.id, { x, y, width: right - x, height: bottom - y });
    this.clearAround(zone.id);
  }

  /** La zone prend les cartes dans son cadre et lâche celles qui en sont sorties. `onlyFree` : elle ne prend que les cartes libres. */
  claimCards(id: string, onlyFree = false) {
    const zone = this.zones.get(id);
    if (!zone) return;
    const inside = [...this.cards.values()].filter((c) => contains(zone, cardCenter(c)) && (!onlyFree || !c.zoneId || c.zoneId === id));
    const kept = new Set(inside.map((c) => c.id));
    for (const c of [...this.cards.values()]) {
      if (kept.has(c.id)) this.moveTo(c, id);
      else if (c.zoneId === id) this.moveTo(c, undefined);
    }
    for (const c of inside) this.settleCard(c.id);
    this.clearAround(id);
  }

  /** Écarte les autres zones (avec leurs cartes) et les cartes libres : deux zones ne se chevauchent jamais. */
  private clearAround(id: string) {
    const zone = this.zones.get(id);
    if (!zone) return;
    const free = [...this.cards.values()].filter((c) => !c.zoneId).map((c) => ({ id: c.id, x: c.x, y: c.y, ...CARD }));
    const moves = makeRoom(zone, [...[...this.zones.values()].filter((z) => z.id !== id), ...free]);
    for (const c of [...this.cards.values()]) {
      const m = moves.get(c.zoneId || c.id);
      if (m) this.patchCard(c.id, { x: c.x + m.dx, y: c.y + m.dy });
    }
    for (const [z, m] of moves) {
      const other = this.zones.get(z);
      if (other) this.patchZone(z, { x: other.x + m.dx, y: other.y + m.dy });
    }
  }

  /** Enlève seulement le cadre : les cartes restent, hors zone. */
  ungroupZone(id: string) {
    this.transact(() => {
      this.zones.delete(id);
      for (const c of this.cards.values()) if (c.zoneId === id) this.cards.set(c.id, { ...c, zoneId: undefined });
    });
  }
}

/** Valeurs d'une Y.Map sous forme de tableau React, mis à jour à chaque changement. */
export function useYMap<T>(map: Y.Map<T>): T[] {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const h = () => setTick((t) => t + 1);
    map.observe(h);
    // La map a pu changer entre le premier rendu et l'abonnement (synchro rapide) : on relit.
    h();
    return () => map.unobserve(h);
  }, [map]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => Array.from(map.values()), [map, tick]);
}

/** Contenu d'une Y.Map sous forme d'objet clé → valeur, mis à jour à chaque changement. */
export function useYRecord<T>(map: Y.Map<T>): Record<string, T> {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const h = () => setTick((t) => t + 1);
    map.observe(h);
    h();
    return () => map.unobserve(h);
  }, [map]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => Object.fromEntries(map.entries()) as Record<string, T>, [map, tick]);
}

export function usePeers(cd: CanvasDoc): Peer[] {
  const aw = cd.provider.awareness;
  const subscribe = useMemo(
    () => (cb: () => void) => {
      aw.on("change", cb);
      return () => aw.off("change", cb);
    },
    [aw],
  );
  const snapshot = useMemo(() => {
    let cache: { key: string; peers: Peer[] } = { key: "", peers: [] };
    return () => {
      const peers: Peer[] = [];
      aw.getStates().forEach((s, clientId) => {
        if (clientId === aw.clientID || !s.user) return;
        peers.push({ clientId, name: s.user.name, color: s.user.color, cursor: s.cursor ?? undefined });
      });
      const key = JSON.stringify(peers);
      if (key !== cache.key) cache = { key, peers };
      return cache.peers;
    };
  }, [aw]);
  return useSyncExternalStore(subscribe, snapshot);
}

export function useConnected(cd: CanvasDoc): boolean {
  const [ok, setOk] = useState(cd.provider.wsconnected);
  useEffect(() => {
    const h = ({ status }: { status: string }) => setOk(status === "connected");
    cd.provider.on("status", h);
    // La connexion a pu s'ouvrir avant l'abonnement : on relit l'état.
    setOk(cd.provider.wsconnected);
    return () => cd.provider.off("status", h);
  }, [cd]);
  return ok;
}

export const newId = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
