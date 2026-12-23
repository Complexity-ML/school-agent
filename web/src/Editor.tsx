import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  useReactFlow,
  useViewport,
  type Connection,
  type EdgeChangeset,
  type Node,
  type NodeChangeset,
} from "@xyflow/react";
import { ArrowLeftIcon, FlagIcon, LayoutGridIcon, PlayIcon, PlusIcon, ServerIcon, SquareIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ThemeToggle } from "@/components/theme-toggle";
import { BotCamera } from "./BotCamera";
import { api, type Palette, type SourceCard, type Catalog, type Project } from "./api";
import { CanvasDoc, newId, useConnected, usePeers, useYMap, useYRecord, type BoundsLive, type CardLive, type RunEntry, type WireLive } from "./collab";
import { payloadOf } from "./bindings";
import { TypedEdgeView, type TypedEdge } from "./edges";
import { FAMILY_COLOR, Icon, operationIcon, serviceIcon } from "./icons";
import { CardInspector, ZoneInspector } from "./Inspector";
import { CardNodeView, ZoneNodeView, type CardNode, type ZoneNode } from "./nodes";
import type { CardInstance } from "./types/generated/CardInstance";
import type { CardKind } from "./types/generated/CardKind";
import type { Wire } from "./types/generated/Wire";
import type { WireCheck } from "./types/generated/WireCheck";
import { boxFrom, CARD, deleteZone, groupColumns, ping, subscriptions, zoneActivity, zoneAt, type Box } from "./zones";
import { addTranslations, t } from "@/i18n";

/** En dessous de ce zoom, le canevas passe au niveau « Zones ». */
const ZONES_LEVEL_ZOOM = 0.4;
/** Durée pendant laquelle un fil montre ses paquets après le passage de données. */
const PACKET_MS = 2600;

const nodeTypes = { card: CardNodeView, zone: ZoneNodeView };

/** Entrée de la carte Agent où se branchent ses outils (school_agent_core::wires). */
const TOOLS_PORT = "tools";

/** Textes d'exemple du catalogue (« Fabrique une pioche en bois. ») dans la langue de l'interface. */
function localDefaults(kind: CardKind): CardInstance["config"] {
  const texts = kind.config.filter((f) => typeof f.default === "string" && ["text", "long_text"].includes(f.kind.type));
  return Object.fromEntries(texts.filter((f) => t(f.default as string) !== f.default).map((f) => [f.key, t(f.default as string)]));
}

/** Carte d'un type retiré de School Agent : affichée telle quelle pour pouvoir la supprimer. */
function removedKind(id: string, wires: Wire[]): CardKind {
  const ports = (list: string[]) => [...new Set(list)].map((p) => ({ id: p, label: p, port_type: "event" as const }));
  return {
    id: "removed",
    family: "logic",
    label: t("Carte retirée · à supprimer"),
    description: t("Ce type de carte n’existe plus dans School Agent."),
    icon: "flow",
    inputs: ports(wires.filter((w) => w.target === id).map((w) => w.targetPort)),
    outputs: ports(wires.filter((w) => w.source === id).map((w) => w.sourcePort)),
    config: [],
    cost: { base_monthly_eur: 0, per_1k_runs_eur: 0, per_gb_month_eur: 0 },
    writes_externally: false,
    beta: false,
  };
}
const edgeTypes = { typed: TypedEdgeView };

type AnyNode = CardNode | ZoneNode;

type Dragged = { zone: true } | { card: string; source?: SourceCard } | { objective: Catalog["objectives"][number] };
/** Place d'un élément dont le pointeur tient le milieu. */
const cardAt = (p: { x: number; y: number }) => ({ x: Math.round(p.x - CARD.width / 2), y: Math.round(p.y - 35) });
/** Cadre de la zone qu'un objectif crée quand on le lâche dans le vide : une ligne de cartes. */
const objectiveBox = (o: Catalog["objectives"][number], p: { x: number; y: number }): Box => {
  const width = 260 * (o.steps.length - (o.rule ? 0 : 1)) + CARD.width + 48;
  return { x: Math.round(p.x - width / 2), y: Math.round(p.y - 130), width, height: 262 };
};
/** Cadre de la zone qu'une carte crée autour d'elle. */
const cardFrame = (c: { x: number; y: number }): Box => ({ x: c.x - 24, y: c.y - 78, width: CARD.width + 48, height: CARD.height + 102 });
const zoneBox = (p: { x: number; y: number }): Box => ({ x: Math.round(p.x - 260), y: Math.round(p.y - 130), width: 520, height: 260 });

export function Editor({ projectId }: { projectId: string }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cd, setCd] = useState<CanvasDoc | null>(null);

  useEffect(() => {
    Promise.all([api.catalog(), api.project(projectId)])
      .then(([c, p]) => {
        addTranslations(c.wikiEn);
        setCatalog(c);
        setProject(p);
      })
      .catch((e) => setError(String(e)));
  }, [projectId]);

  // Une mise à jour du serveur peut apporter des cartes et des objectifs : la palette les montre sans recharger la page.
  useEffect(() => {
    const refresh = () =>
      api.catalog().then((next) => (addTranslations(next.wikiEn), setCatalog((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next))), () => {});
    const timer = setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  useEffect(() => {
    const doc = new CanvasDoc(projectId);
    setCd(doc);
    return () => doc.destroy();
  }, [projectId]);

  if (error)
    return (
      <div className="mx-auto max-w-lg p-10">
        <Alert variant="destructive">
          <AlertTitle>{t("Impossible d'ouvrir le projet")}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
        <Button variant="outline" className="mt-4" asChild>
          <a href="#/">
            <ArrowLeftIcon />{t(" Mes projets")}</a>
        </Button>
      </div>
    );
  if (!catalog || !project || !cd) return <div className="p-10 text-center text-sm text-muted-foreground">{t("Chargement du canevas…")}</div>;
  return (
    <ReactFlowProvider>
      <Canvas cd={cd} catalog={catalog} project={project} setProject={setProject} />
    </ReactFlowProvider>
  );
}

function Canvas({
  cd,
  catalog,
  project,
  setProject,
}: {
  cd: CanvasDoc;
  catalog: Catalog;
  project: Project;
  setProject: (p: Project) => void;
}) {
  const [palette,setPalette]=useState<Palette>();
  const [search,setSearch]=useState("");
  useEffect(()=>{
    let active=true;
    const load=()=>api.palette(project.id).then(p=>{if(active)setPalette(p)}).catch(()=>{if(active)setPalette(undefined)});
    void load();
    const timer=setInterval(load,15000);
    window.addEventListener("focus",load);
    return ()=>{active=false;clearInterval(timer);window.removeEventListener("focus",load)};
  },[project.id,project.betaBounded]);
  const matches=(text:string)=>text.toLowerCase().includes(search.trim().toLowerCase());
  const available=catalog.cards.filter(k=>palette?.builtins.includes(k.id) && matches(t(k.label)));
  const readonly = project.role === "reader";
  const cards = useYMap(cd.cards);
  const wires = useYMap(cd.wires);
  const zones = useYMap(cd.zones);
  const live = useYRecord(cd.live);
  const runsLive = useYRecord(cd.runs);
  const proposals = useYMap(cd.proposals);
  const pending = useMemo(() => proposals.filter((p) => p.status === "pending").sort((a, b) => a.at - b.at), [proposals]);
  const peers = usePeers(cd);
  const connected = useConnected(cd);
  const rf = useReactFlow<AnyNode, TypedEdge>();
  const { zoom } = useViewport();
  const level: "zones" | "cards" = zoom < ZONES_LEVEL_ZOOM ? "zones" : "cards";

  const { resolvedTheme } = useTheme();
  const dark = resolvedTheme === "dark";

  // ---- Exécution : horloge locale pour faire vivre les paquets sur les fils.
  const [now, setNow] = useState(() => Date.now());
  const lastPacket = useMemo(() => {
    let m = 0;
    for (const [k, v] of Object.entries(live)) if (k.startsWith("wire:") && v) m = Math.max(m, (v as WireLive).at);
    return m;
  }, [live]);
  useEffect(() => {
    if (Date.now() - lastPacket > PACKET_MS) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [lastPacket, now]);

  const [engineReady, setEngineReady] = useState<boolean | null>(null);
  useEffect(() => {
    api.engine().then((e) => setEngineReady(e.ready)).catch(() => setEngineReady(false));
  }, []);

  const activeRuns = useMemo(
    () => Object.entries(runsLive).filter(([, r]) => r && (r as RunEntry).status === "running") as [string, RunEntry][],
    [runsLive],
  );
  const activity = useMemo(() => new Map(zones.map(z => [z.id, zoneActivity(z, cards, live, runsLive)])), [zones, cards, live, runsLive]);
  const links = useMemo(() => [...wires, ...subscriptions(zones, cards, wires)], [zones, cards, wires]);

  const fail = useCallback((e: unknown) => toast.error(t(e instanceof Error ? e.message : String(e))), []);
  const notify = useCallback((text: string) => toast.warning(text), []);

  const run = useCallback(
    async (triggerId: string) => {
      const card = cd.cards.get(triggerId);
      if (!card) return;
      let payload: unknown;
      try {
        payload = payloadOf(card);
      } catch {
        notify(t("Les données d'essai du déclencheur ne sont pas du JSON valide."));
        return;
      }
      try {
        await api.startRun(project.id, triggerId, payload);
      } catch (e) {
        fail(e);
      }
    },
    [cd, project.id, fail, notify],
  );

  const decide = useCallback(
    (cardId: string, runId: string, approved: boolean) => api.decide(project.id, runId, cardId, approved).catch(fail),
    [project.id, fail],
  );
  const stop = useCallback((zoneId?: string) => api.stop(project.id, zoneId).catch(fail), [project.id, fail]);

  const toggleBeta = async () => {
    try {
      setProject(await api.patchProject(project.id, { betaBounded: !project.betaBounded }));
    } catch (e) {
      fail(e);
    }
  };

  const kindOf = useCallback((id: string) => catalog.cards.find((c) => c.id === id), [catalog]);
  const portType = useCallback(
    (cardId: string, portId: string, dir: "in" | "out") => {
      const card = cd.cards.get(cardId);
      const kind = card && kindOf(card.kind);
      const ports = dir === "in" ? kind?.inputs : kind?.outputs;
      return ports?.find((p) => p.id === portId)?.port_type;
    },
    [cd, kindOf],
  );
  const colorOf = useCallback((t?: string) => catalog.portTypes.find((p) => p.id === t)?.color ?? "#999", [catalog]);


  const onZoneResize = useCallback(
    (id: string, r: { x: number; y: number; width: number; height: number }) =>
      cd.transact(() => {
        cd.patchZone(id, { x: r.x, y: r.y, width: r.width, height: r.height });
        cd.claimCards(id);
      }),
    [cd],
  );

  // ---- Ping du plan : les cartes que rien ne mène à jouer, par zone, et celles où il manque un fil.
  const silent = useMemo(() => {
    const starts = cards.filter((c) => kindOf(c.kind)?.family === "trigger").map((c) => c.id);
    const reached = ping(links, starts);
    const missed = cards.filter((c) => !reached.has(c.id));
    const fed = new Set([...links.map((w) => w.target), ...links.filter((w) => w.targetPort === TOOLS_PORT).map((w) => w.source)]);
    const byZone = new Map<string, number>();
    for (const c of missed) if (c.zoneId) byZone.set(c.zoneId, (byZone.get(c.zoneId) ?? 0) + 1);
    return { missed, zones: byZone, cut: new Map(missed.filter((c) => !fed.has(c.id)).map((c) => [c.id, c])), started: starts.length > 0 };
  }, [cards, links, kindOf]);

  // ---- Nœuds React Flow dérivés du document Yjs (on garde sélection et mesures locales).
  const [nodes, setNodes] = useState<AnyNode[]>([]);
  useEffect(() => {
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      const keep = (n: AnyNode): AnyNode => {
        const o = old.get(n.id);
        return o ? ({ ...n, selected: o.selected, measured: o.measured } as AnyNode) : n;
      };
      const zoneNodes: ZoneNode[] = zones.map((z) => ({
        id: z.id,
        type: "zone",
        position: { x: z.x, y: z.y },
        width: z.width,
        height: z.height,
        zIndex: -1,
        dragHandle: level === "cards" ? ".zone-head" : undefined,
        data: {
          zone: z,
          summary: level === "zones",
          activity: activity.get(z.id)!,
          silent: silent.zones.get(z.id) ?? 0,
          onStop: readonly ? undefined : stop,
          onResize: onZoneResize,
        },
      }));
      const cardNodes: CardNode[] = cards.flatMap((c) => {
        const kind = kindOf(c.kind) ?? removedKind(c.id, [...cd.wires.values()]);
        return [
          {
            id: c.id,
            type: "card" as const,
            position: { x: c.x, y: c.y },
            hidden: level === "zones" && !!c.zoneId,
            data: {
              card: c,
              kind,
              portColor: catalog.portTypes,
              live: (live[`card:${c.id}`] ?? undefined) as CardLive | undefined,
              bounds: (live[`bounds:${c.id}`] ?? undefined) as BoundsLive | undefined,
              onDecide: readonly ? undefined : decide,
              cutOff: silent.cut.has(c.id),
              onQuota: readonly ? undefined : (id: string, n: number) => cd.setQuota(id, n),
            },
          },
        ];
      });
      return [...zoneNodes, ...cardNodes].map(keep);
    });
  }, [cd, cards, zones, level, activity, kindOf, catalog, onZoneResize, live, decide, stop, readonly, silent]);

  // ---- Fils : au niveau Zones, les fils entre zones se fondent en un faisceau.
  const [selectedEdges, setSelectedEdges] = useState<Set<string>>(new Set());
  const edges: TypedEdge[] = useMemo(() => {
    const packet = (id: string) => {
      const l = live[`wire:${id}`] as WireLive | undefined;
      return l && now - l.at < PACKET_MS ? l : undefined;
    };
    if (level === "cards") {
      return links.map((w) => ({
        selectable: !w.id.startsWith("listen:"),
        deletable: !w.id.startsWith("listen:"),
        id: w.id,
        type: "typed" as const,
        source: w.source,
        sourceHandle: w.sourcePort,
        target: w.target,
        targetHandle: w.targetPort,
        selected: selectedEdges.has(w.id),
        data: { subscription: w.id.startsWith("listen:"), tool: w.targetPort === TOOLS_PORT, color: colorOf(portType(w.source, w.sourcePort, "out")), live: !!packet(w.id), items: packet(w.id)?.items },
      }));
    }
    const zoneOf = new Map(cards.map((c) => [c.id, c.zoneId]));
    const bundles = new Map<string, TypedEdge>();
    for (const w of links) {
      const zs = zoneOf.get(w.source);
      const zt = zoneOf.get(w.target);
      const s = zs ?? w.source;
      const t = zt ?? w.target;
      if (s === t) continue;
      const key = `bundle:${s}->${t}`;
      const b = bundles.get(key);
      if (b) {
        b.data!.bundle! += 1;
        if (packet(w.id)) b.data!.live = true;
        continue;
      }
      bundles.set(key, {
        id: key,
        type: "typed",
        source: s,
        sourceHandle: zs ? "out" : w.sourcePort,
        target: t,
        targetHandle: zt ? "in" : w.targetPort,
        selectable: false,
        data: { subscription: w.id.startsWith("listen:"), tool: w.targetPort === TOOLS_PORT, color: colorOf(portType(w.source, w.sourcePort, "out")), live: !!packet(w.id), bundle: 1 },
      });
    }
    return [...bundles.values()];
  }, [level, links, cards, selectedEdges, live, now, colorOf, portType]);

  // ---- Changements venant de React Flow -> document Yjs.
  const onNodesChange = useCallback(
    (changes: NodeChangeset<AnyNode>) => {
      setNodes((nds) => changes.applyTo(nds));
      cd.transact(() => {
        for (const ch of changes) {
          if (ch.type === "position" && ch.position) {
            const zone = cd.zones.get(ch.id);
            if (zone) {
              const dx = ch.position.x - zone.x;
              const dy = ch.position.y - zone.y;
              cd.patchZone(ch.id, { x: ch.position.x, y: ch.position.y });
              // Déplacer une zone déplace ses cartes (pas quand on la redimensionne).
              if (ch.dragging)
                for (const c of cd.cards.values()) if (c.zoneId === ch.id) cd.patchCard(c.id, { x: c.x + dx, y: c.y + dy });
            } else {
              cd.patchCard(ch.id, { x: ch.position.x, y: ch.position.y });
            }
          } else if (ch.type === "remove") {
            if (cd.zones.has(ch.id)) deleteZone(cd, ch.id);
            else cd.removeCard(ch.id);
          }
        }
      });
    },
    [cd],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChangeset<TypedEdge>) => {
      for (const ch of changes) {
        if (ch.type === "select")
          setSelectedEdges((s) => {
            const n = new Set(s);
            if (ch.selected) n.add(ch.id);
            else n.delete(ch.id);
            return n;
          });
        else if (ch.type === "remove") cd.wires.delete(ch.id);
      }
    },
    [cd],
  );

  // Le cadre fait foi : une carte lâchée dans une zone en devient membre, une carte sortie la quitte,
  // et une zone posée sur des cartes libres les prend.
  const onNodeDragStop = useCallback(
    (_: unknown, node: Node, moved: Node[]) =>
      cd.transact(() => {
        for (const n of moved.length ? moved : [node]) {
          if (cd.zones.has(n.id)) cd.claimCards(n.id, true);
          else cd.settleCard(n.id);
        }
      }),
    [cd],
  );

  // ---- Fils typés : le serveur dit si c'est compatible et propose une carte pont.
  const addWire = useCallback(
    (source: string, sourcePort: string, target: string, targetPort: string) => {
      const owner = cd.cards.get(target)?.zoneId;
      if (targetPort !== TOOLS_PORT && owner && cd.zones.get(owner)?.entryCard === target) {
        notify(t("Cette entrée écoute déjà un événement. Retirez l’abonnement dans la zone."));
        return;
      }
      const id = `w_${source}_${sourcePort}_${target}_${targetPort}`;
      cd.wires.set(id, { id, source, sourcePort, target, targetPort });
    },
    [cd, notify],
  );

  const insertBridge = useCallback(
    (conn: Connection, bridgeKind: string) => {
      const kind = kindOf(bridgeKind);
      const s = cd.cards.get(conn.source);
      const t = cd.cards.get(conn.target);
      const from = portType(conn.source, conn.sourceHandle!, "out");
      const to = portType(conn.target, conn.targetHandle!, "in");
      if (!kind || !s || !t) return;
      const inPort = kind.inputs.find((p) => p.port_type === from);
      const outPort = kind.outputs.find((p) => p.port_type === to);
      if (!inPort || !outPort) return;
      const id = newId("c");
      cd.transact(() => {
        cd.cards.set(id, {
          id,
          kind: kind.id,
          label: kind.label,
          x: (s.x + t.x) / 2,
          y: (s.y + t.y) / 2 + 90,
          zoneId: t.zoneId,
          config: {},
        });
        addWire(conn.source, conn.sourceHandle!, id, inPort.id);
        addWire(id, outPort.id, conn.target, conn.targetHandle!);
      });
    },
    [cd, kindOf, portType, addWire],
  );

  const onConnect = useCallback(
    async (conn: Connection) => {
      if (!conn.sourceHandle || !conn.targetHandle || conn.source === conn.target) return;
      if (!cd.cards.has(conn.source) || !cd.cards.has(conn.target)) return;
      const from = portType(conn.source, conn.sourceHandle, "out");
      const to = portType(conn.target, conn.targetHandle, "in");
      if (!from || !to) return;
      const check: WireCheck = await fetch(`/api/wires/check?from=${from}&to=${to}`).then((r) => r.json());
      if (check.status === "ok") {
        addWire(conn.source, conn.sourceHandle, conn.target, conn.targetHandle);
        return;
      }
      const bridge = check.bridge && palette?.builtins.includes(check.bridge) ? kindOf(check.bridge) : undefined;
      toast.warning(check.reason, {
        duration: bridge ? 12_000 : undefined,
        action: bridge ? { label: t("Insérer « {0} »", t(bridge.label)), onClick: () => insertBridge(conn, bridge.id) } : undefined,
      });
    },
    [cd, portType, addWire, kindOf, insertBridge, palette],
  );

  // ---- Ajout depuis la palette : un clic pose l'élément dans la vue, un glisser-déposer là où on le lâche.
  const wrapper = useRef<HTMLDivElement>(null);
  const viewCenter = () => {
    const r = wrapper.current!.getBoundingClientRect();
    return rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  };
  /** Sélectionne l'élément ajouté et le montre s'il est hors de la vue. */
  const reveal = (id: string, box: { x: number; y: number; width: number; height: number }) =>
    requestAnimationFrame(() => {
      setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === id }) as AnyNode));
      const r = wrapper.current!.getBoundingClientRect();
      const a = rf.flowToScreenPosition(box);
      const b = rf.flowToScreenPosition({ x: box.x + box.width, y: box.y + box.height });
      if (a.x < r.left || a.y < r.top || b.x > r.right || b.y > r.bottom) rf.setCenter(box.x + box.width / 2, box.y + box.height / 2, { zoom: rf.getZoom(), duration: 300 });
    });
  const addCard = (kindId: string, source?: SourceCard, drop?: { x: number; y: number }) => {
    const kind = kindOf(kindId)!;
    const id = newId("c");
    const all = Array.from(cd.cards.values());
    const near = selectedCard && cd.cards.get(selectedCard.id);
    const p = drop ?? viewCenter();
    let at = !drop && near ? { x: near.x + 260, y: near.y } : cardAt(p);
    // Au clic, la carte glisse vers la droite jusqu'à une place libre.
    if (!drop) while (all.some((c) => Math.abs(c.x - at.x) < CARD.width + 20 && Math.abs(c.y - at.y) < CARD.height)) at = { ...at, x: at.x + 260 };
    cd.transact(() => {
      cd.cards.set(id, { id, kind: kindId, label: source?.label ?? kind.label, ...at, config: source?.config ?? localDefaults(kind), zoneId: drop ? undefined : near?.zoneId });
      // Lâchée dans le vide, la carte crée sa zone autour d'elle, comme un objectif.
      if (!zoneAt(cd.zones.values(), { x: at.x + CARD.width / 2, y: at.y + 35 })) {
        const z = newId("z");
        cd.zones.set(z, { ...cardFrame(at), id: z, label: t(kind.label), color: "#F1EFE8" });
      }
      cd.settleCard(id);
      const zone = cd.cards.get(id)?.zoneId;
      if (zone) cd.claimCards(zone, true);
    });
    reveal(id, { ...at, ...CARD });
  };
  /** Crée la zone exactement dans ce cadre, avec les cartes qui s'y trouvent. */
  const addZone = (box: Box) => {
    const id = newId("z");
    cd.transact(() => {
      cd.zones.set(id, { id, label: t("Nouvelle zone"), ...box, color: "#F1EFE8" });
      cd.claimCards(id);
    });
    reveal(id, box);
  };
  // Dessin d'une zone : le bouton « Zone » arme le crayon, un tracé sur le canevas fixe le cadre.
  const [drawing, setDrawing] = useState(false);
  useEffect(() => {
    if (!drawing) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && (setDrawing(false), setGhost(null));
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [drawing]);
  const pen = useRef<{ x: number; y: number } | null>(null);
  const flowPoint = (e: React.PointerEvent) => rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
  const startZone = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pen.current = flowPoint(e);
  };
  const drawZone = (e: React.PointerEvent) => {
    if (pen.current) setGhost({ label: t("Nouvelle zone"), zone: true, box: boxFrom(pen.current, flowPoint(e)) });
  };
  const endZone = (e: React.PointerEvent) => {
    if (!pen.current) return;
    const box = boxFrom(pen.current, flowPoint(e));
    // Un clic sans tracé pose un cadre de taille courante, centré sur le pointeur.
    addZone(box.width < 40 && box.height < 40 ? zoneBox(pen.current) : { ...box, width: Math.max(box.width, 200), height: Math.max(box.height, 140) });
    pen.current = null;
    setGhost(null);
    setDrawing(false);
  };
  /** Dans la zone donnée, sinon dans une nouvelle zone à cet endroit, sinon dans la zone de son thème. */
  const addObjective = (o: Catalog["objectives"][number], where: { zone?: string; at?: { x: number; y: number } }) =>
    api.addObjective(project.id, o.id, where).then(() => toast.success(t("Objectif « {0} » ajouté", t(o.label))), fail);

  // Glisser depuis la palette, à la souris : un aperçu à l'échelle suit le pointeur et montre la place
  // exacte où l'élément sera posé. Un simple clic (sans bouger) l'ajoute dans la vue. Échap annule.
  const [ghost, setGhost] = useState<{ label: string; zone: boolean; box: Box } | null>(null);
  /** Zone qui recevra ce qu'on est en train de déplacer. */
  const [host, setHost] = useState<Box>();
  const dragged = useRef(false);
  const place = (item: Dragged, p: { x: number; y: number }): Box =>
    "zone" in item ? zoneBox(p) : "objective" in item && !zoneAt(cd.zones.values(), p) ? objectiveBox(item.objective, p) : zoneAt(cd.zones.values(), p) ? { ...cardAt(p), ...CARD } : cardFrame(cardAt(p));
  const drop = (item: Dragged, p: { x: number; y: number }) => {
    if ("zone" in item) return addZone(zoneBox(p));
    if ("card" in item) return addCard(item.card, item.source, p);
    const zone = zoneAt(cd.zones.values(), p);
    const { x, y } = objectiveBox(item.objective, p);
    void addObjective(item.objective, zone ? { zone: zone.id } : { at: { x, y } });
  };
  const draggable = (item: Dragged, label: string) => ({
    onPointerDown: (down: React.PointerEvent) => {
      dragged.current = false;
      if (readonly || down.button !== 0 || down.pointerType === "touch") return;
      const over = (e: PointerEvent) => {
        const r = wrapper.current!.getBoundingClientRect();
        return e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom;
      };
      const at = (e: PointerEvent) => rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const move = (e: PointerEvent) => {
        if (!dragged.current && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 5) return;
        dragged.current = true;
        const inside = over(e);
        setHost(inside && !("zone" in item) ? zoneAt(cd.zones.values(), at(e)) : undefined);
        const box = place(item, at(e));
        setGhost(inside ? { label, zone: box.width > CARD.width, box } : null);
      };
      const end = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", end);
        window.removeEventListener("keydown", key);
        setGhost(null);
        setHost(undefined);
      };
      const up = (e: PointerEvent) => {
        end();
        if (dragged.current && over(e)) drop(item, at(e));
      };
      const key = (e: KeyboardEvent) => e.key === "Escape" && end();
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", end);
      window.addEventListener("keydown", key);
    },
    // Le clic qui suit un glisser-déposer n'ajoute pas un second élément.
    onClickCapture: (e: React.MouseEvent) => {
      if (dragged.current) e.stopPropagation();
      dragged.current = false;
    },
  });

  const organize = () => {
    if (cd.zones.size || !cd.cards.size) return;
    const groups = groupColumns(Array.from(cd.cards.values()), id=>kindOf(id)?.family);
    cd.transact(()=>{
      for(const group of groups) {
        const id=newId("z");
        const x=group.cards[0].x-24;
        const y=Math.min(...group.cards.map(c=>c.y))-78;
        const bottom=Math.max(...group.cards.map(c=>c.y+(rf.getNode(c.id)?.measured?.height ?? 110)));
        cd.zones.set(id,{id,label:group.label,color:group.color,x,y,width:group.right+24-x,height:Math.max(260,bottom+36-y)});
        for(const c of group.cards) cd.patchCard(c.id,{zoneId:id});
      }
    });
    requestAnimationFrame(()=>rf.fitView({padding:0.1,duration:300}));
  };

  const onPointerMove = (e: React.PointerEvent) => {
    cd.setCursor(rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  };

  const selectedNode = nodes.find((n) => n.selected);
  const selectedCard = selectedNode?.type === "card" ? cards.find((c) => c.id === selectedNode.id) : undefined;
  const selectedZone = selectedNode?.type === "zone" ? zones.find((z) => z.id === selectedNode.id) : undefined;

  const triggerToRun = () => {
    const triggers = cards.filter((c) => kindOf(c.kind)?.family === "trigger");
    const local = triggers.filter((c) => selectedZone && c.zoneId === selectedZone.id);
    const chosen =
      selectedCard && kindOf(selectedCard.kind)?.family === "trigger"
        ? selectedCard
        : local.length === 1
          ? local[0]
          : triggers.length === 1
            ? triggers[0]
            : undefined;
    if (chosen) run(chosen.id);
    else notify(triggers.length ? t("Sélectionnez le déclencheur à exécuter.") : t("Ajoutez un déclencheur pour exécuter le flux."));
  };

  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b bg-background px-3">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" asChild>
              <a href="#/" aria-label={t("Retour à mes projets")}>
                <ArrowLeftIcon />
              </a>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("Mes projets")}</TooltipContent>
        </Tooltip>
        <Breadcrumb className="min-w-0">
          <BreadcrumbList className="flex-nowrap">
            <BreadcrumbItem className="hidden md:inline-flex">
              <BreadcrumbLink href="#/">{t("Projets")}</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="hidden md:inline-flex" />
            <BreadcrumbItem className="min-w-0">
              <BreadcrumbPage className="truncate font-medium">{project.name}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        {readonly && <Badge variant="secondary">{t("Lecture seule")}</Badge>}
        <Tabs
          value={level}
          onValueChange={(v) => (v === "zones" ? rf.fitView({ maxZoom: 0.35, duration: 300 }) : rf.zoomTo(1, { duration: 300 }))}
        >
          <TabsList>
            <TabsTrigger value="zones">{t("Zones")}</TabsTrigger>
            <TabsTrigger value="cards">{t("Cartes")}</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="flex-1" />
        <Badge variant="outline" className={connected ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}>
          <span className={`size-1.5 rounded-full ${connected ? "bg-emerald-500" : "bg-destructive"}`} />
          {connected ? t("Synchronisé") : t("Hors ligne")}
        </Badge>
        <div className="hidden -space-x-2 lg:flex">
          {[{ clientId: -1, name: cd.user.name + t(" (vous)"), color: cd.user.color }, ...peers].map((p) => (
            <Tooltip key={p.clientId}>
              <TooltipTrigger asChild>
                <Avatar className="size-7 ring-2 ring-background">
                  <AvatarFallback className="text-[11px] font-semibold text-white" style={{ background: p.color }}>
                    {p.name.slice(0, 1).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
              </TooltipTrigger>
              <TooltipContent>{p.name}</TooltipContent>
            </Tooltip>
          ))}
        </div>
        {!readonly && (
          <>
            <Separator orientation="vertical" className="h-6" />
            <div className="flex items-center gap-2" title={t("Cartes de commande, Bornes et Vérification : séquences validées par paliers")}>
              <Switch id="beta-bounded" checked={project.betaBounded} onCheckedChange={toggleBeta} />
              <Label htmlFor="beta-bounded" className="hidden text-xs whitespace-nowrap 2xl:inline">{t("Automatisation bornée")}</Label>
              <Badge variant="outline" className="border-rose-300 text-rose-700 dark:border-rose-800 dark:text-rose-300">{t("bêta")}</Badge>
            </div>
            {activeRuns.length > 0 && (
              <Button variant="destructive" onClick={() => stop()} title={t("Arrêter toutes les exécutions en cours du projet")}>
                <SquareIcon />{t(" Tout arrêter (")}{activeRuns.length})
              </Button>
            )}
            <Button
              disabled={engineReady === false}
              onClick={triggerToRun}
              title={engineReady === false ? t("Le moteur d'exécution (Temporal) n'est pas connecté") : t("Exécuter le flux depuis le déclencheur")}
            >
              <PlayIcon />{t(" Exécuter")}</Button>
          </>
        )}
        <ThemeToggle />
      </header>

      <div className="flex min-h-0 flex-1">
        {!readonly && (
          <aside className="flex w-56 shrink-0 flex-col border-r bg-sidebar">
            <div className="grid gap-1.5 border-b p-2">
              <Button variant={drawing ? "default" : "outline"} size="sm" aria-pressed={drawing} onClick={() => setDrawing((d) => !d)} {...draggable({ zone: true }, t("Nouvelle zone"))} className="justify-start" title={t("Dessinez un cadre sur le canevas : les cartes dedans lui appartiennent")}>
                <PlusIcon />{t(" Zone")}</Button>
              {!zones.length && cards.length > 0 && (
                <Button variant="outline" size="sm" onClick={organize} className="justify-start" title={t("Regrouper les cartes en place, sans modifier les fils")}>
                  <LayoutGridIcon />{t(" Organiser en zones")}</Button>
              )}
              <Button variant="ghost" size="sm" asChild className="justify-start text-muted-foreground">
                <a href={"#/services/" + project.id}>
                  <ServerIcon />{t(" Services")}</a>
              </Button>
              <Input value={search} onChange={e=>setSearch(e.target.value)} placeholder={t("Rechercher une carte")} aria-label={t("Rechercher une carte")} className="h-8"/>
            </div>
            <ScrollArea className="min-h-0 flex-1">
              <div className="p-2">
                {palette?.sources.length===0 && <div className="mb-3 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">{t("Aucun service associé")}<a className="mt-2 block font-medium text-foreground underline" href={"#/services/"+project.id}>{t("Associer un service")}</a>
                </div>}
                {!palette && <p className="p-2 text-xs text-muted-foreground">{t("Palette indisponible · actualisation automatique")}</p>}
                {palette?.sources.map(source=><div className="mb-3" key={source.id}>
                  <div className="flex items-center gap-1.5 px-2 pt-2 text-xs font-semibold"><Icon name={serviceIcon(source.kind)} size={13}/>{source.name}</div>
                  {source.error && <p className="p-2 text-xs text-destructive">{source.error}</p>}
                  {source.cards.filter(c=>matches(c.label+" "+source.name)).slice(0,100).map(c=>
                    <Button key={c.config.capabilityId} disabled={!c.kind} variant="ghost" className="h-auto w-full justify-start px-2 py-2" onClick={()=>addCard(c.kind,c)} {...draggable({ card: c.kind, source: c }, c.label)} title={c.config.capabilityId}>
                      <span className="card-icon" style={{background:operationIcon(c.config.capabilityId,c.access).color}}><Icon name={operationIcon(c.config.capabilityId,c.access).icon} size={12} color="#fff"/></span><span className="min-w-0 text-left"><span className="block truncate">{c.label}</span>
                      <span className="block truncate text-[11px] font-normal text-muted-foreground">{c.kind==="source_event"&&!palette.inbound?t("Événement · test manuel"):c.mode}</span></span>
                    </Button>)}
                  {source.cards.length>100 && <div className="p-2 text-xs text-muted-foreground">{t("100 résultats maximum. Affinez la recherche.")}</div>}
                </div>)}
                {!readonly && catalog.objectives.some((o) => matches(t(o.label) + " " + t(o.theme))) && (
                  <div className="mb-2">
                    <div className="px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide uppercase" style={{ color: FAMILY_COLOR.minecraft }}>{t("Objectifs")}</div>
                    <p className="px-2 pb-1 text-[11px] text-muted-foreground">{t("Une question et son action, à la suite du dernier objectif. Cliquez, ou glissez dans une zone.")}</p>
                    {[...new Set(catalog.objectives.map((o) => o.theme))].map((theme) => {
                      const goals = catalog.objectives.filter((o) => o.theme === theme && matches(t(o.label) + " " + t(theme)));
                      if (!goals.length) return null;
                      return (
                        <section key={theme} aria-label={t(theme)} className="mb-1.5">
                          <h3 className="px-2 pt-1.5 pb-0.5 text-xs font-semibold">{t(theme)}</h3>
                          {goals.map((o) => (
                            <Button
                              key={o.id}
                              variant="ghost"
                              size="sm"
                              className="w-full justify-start font-normal"
                              title={o.rule ? t("{0} Règle : {1}", t(o.description), o.rule) : t(o.description)}
                              onClick={() => addObjective(o, { zone: selectedZone?.id })}
                              {...draggable({ objective: o }, t(o.label))}
                            >
                              <span className="card-icon" style={{ background: FAMILY_COLOR.minecraft }}>
                                <FlagIcon size={12} color="#fff" />
                              </span>
                              <span className="truncate">{t(o.label)}</span>
                            </Button>
                          ))}
                        </section>
                      );
                    })}
                  </div>
                )}
                {catalog.families
                  .filter(f=>available.some(c=>c.family===f.id))
                  .map((f) => (
                    <div key={f.id} className="mb-2">
                      <div className="px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide uppercase" style={{ color: FAMILY_COLOR[f.id] }}>
                        {t(f.label)}
                      </div>
                      {available
                        .filter((c) => c.family === f.id && (project.betaBounded || !c.beta))
                        .map((c) => (
                          <Button
                            key={c.id}
                            variant="ghost"
                            size="sm"
                            className="w-full justify-start font-normal"
                            onClick={() => addCard(c.id)}
                            {...draggable({ card: c.id }, t(c.label))}
                            title={t(c.description)}
                          >
                            <span className="card-icon" style={{ background: FAMILY_COLOR[c.family] }}>
                              <Icon name={c.icon} size={12} color="#fff" />
                            </span>
                            <span className="truncate">{t(c.label)}</span>
                          </Button>
                        ))}
                    </div>
                  ))}
                <Separator className="my-2" />
                <div className="grid gap-1 px-2 pb-2 text-xs text-muted-foreground">
                  {catalog.portTypes.map((p) => (
                    <div key={p.id} className="flex items-center gap-2">
                      <span className="inline-block h-[3px] w-4 rounded" style={{ background: p.color }} /> {t(p.label)}
                    </div>
                  ))}
                </div>
              </div>
            </ScrollArea>
          </aside>
        )}

        <div className="flow relative flex-1" ref={wrapper} onPointerMove={onPointerMove} onPointerLeave={() => cd.setCursor(null)}>
          {ghost && (
            <div
              className={`pointer-events-none fixed z-50 rounded-xl border-2 border-dashed border-foreground/60 bg-foreground/10 px-3 py-2 text-xs font-semibold ${ghost.zone ? "" : "flex items-center"}`}
              style={{ left: rf.flowToScreenPosition(ghost.box).x, top: rf.flowToScreenPosition(ghost.box).y, width: ghost.box.width * rf.getZoom(), height: (ghost.zone ? ghost.box.height : 70) * rf.getZoom() }}
            >
              <span className="truncate">{ghost.label}</span>
            </div>
          )}
          <ReactFlow<AnyNode, TypedEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            nodesDraggable={!readonly}
            nodesConnectable={!readonly}
            elementsSelectable={!readonly}
            // Suppression au clavier : c'est nous qui retirons les cartes, pour recoudre leurs fils.
            onBeforeDelete={async ({ nodes: gone, edges: cut }) => {
              if (!gone.length) return true;
              cd.transact(() => {
                for (const e of cut) if (e.selected) cd.wires.delete(e.id);
                for (const n of gone) {
                  if (cd.zones.has(n.id)) deleteZone(cd, n.id);
                  else if (cd.cards.has(n.id)) cd.removeCard(n.id);
                }
              });
              return false;
            }}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeDrag={(_, n) => setHost(n.type === "card" ? zoneAt(cd.zones.values(), { x: n.position.x + CARD.width / 2, y: n.position.y + 35 }) : undefined)}
            onNodeDragStop={(e, n, all) => {
              setHost(undefined);
              onNodeDragStop(e, n, all);
            }}
            onConnect={readonly ? undefined : onConnect}
            fitView
            // À l'ouverture on reste au niveau Cartes, même si tout ne tient pas à l'écran.
            fitViewOptions={{ padding: 0.2, minZoom: 0.45, maxZoom: 1 }}
            minZoom={0.15}
            maxZoom={2}
            deleteKeyCode={readonly ? null : ["Backspace", "Delete"]}
            // Une zone sélectionnée ne doit pas passer au-dessus de ses cartes.
            elevateNodesOnSelect={false}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color={dark ? "#3f3f46" : "#d4d4d8"} bgColor={dark ? "#121214" : "#fafaf9"} />
            <Controls showInteractive={false} />
            <MiniMap
              pannable
              zoomable
              bgColor={dark ? "#18181b" : "#ffffff"}
              maskColor={dark ? "rgba(9,9,11,0.6)" : "rgba(244,244,245,0.6)"}
              nodeColor={(n) => (n.type === "zone" ? (dark ? "#27272a" : (n as ZoneNode).data.zone.color) : dark ? "#a1a1aa" : "#27272a")}
            />
            <ViewportPortal>
              {host && (
                <div
                  className="pointer-events-none absolute rounded-2xl border-2 border-emerald-500 bg-emerald-500/10"
                  style={{ transform: `translate(${host.x}px, ${host.y}px)`, width: host.width, height: host.height }}
                />
              )}
              {peers
                .filter((p) => p.cursor)
                .map((p) => (
                  <div key={p.clientId} className="cursor" style={{ transform: `translate(${p.cursor!.x}px, ${p.cursor!.y}px) scale(${1 / zoom})` }}>
                    <svg width="18" height="18" viewBox="0 0 18 18">
                      <path d="M1 1l6 15 2-6 6-2z" fill={p.color} stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
                    </svg>
                    <span style={{ background: p.color }}>{p.name}</span>
                  </div>
                ))}
            </ViewportPortal>
          </ReactFlow>
          {drawing && (
            <div className="absolute inset-0 z-20 cursor-crosshair touch-none" onPointerDown={startZone} onPointerMove={drawZone} onPointerUp={endZone}>
              <p className="pointer-events-none absolute top-3 left-3 rounded-md border bg-background px-3 py-1.5 text-xs shadow">
                {t("Dessinez la zone autour des cartes à regrouper · Échap pour annuler")}
              </p>
            </div>
          )}
          {silent.started && silent.cut.size > 0 && (
            <button
              type="button"
              className="absolute bottom-3 left-1/2 z-10 max-w-[70%] -translate-x-1/2 rounded-lg border border-amber-500/60 bg-background px-3 py-2 text-left text-xs shadow-lg"
              title={t("Montrer la carte")}
              onClick={() => {
                const c = [...silent.cut.values()][0];
                rf.setCenter(c.x + CARD.width / 2, c.y + CARD.height / 2, { zoom: 1, duration: 300 });
              }}
            >
              <strong className="text-amber-600 dark:text-amber-400">{t("Plan coupé")}</strong> · {t("{0} carte(s) jamais jouée(s). Fil manquant vers : {1}", silent.missed.length, [...silent.cut.values()].map((c) => t(c.label)).join(", "))}
            </button>
          )}
          <BotCamera projectId={project.id} readonly={readonly} />
          {cards.length === 0 && zones.length === 0 && (
            <div className="pointer-events-none absolute inset-x-0 top-[40%] text-center text-sm text-muted-foreground">
              {readonly ? t("Ce projet est vide.") : t("Ajoutez une zone ou une carte depuis la palette de gauche.")}
            </div>
          )}
          {!readonly && pending.length > 0 && (
            <div className="absolute top-3 left-1/2 z-10 grid w-[min(520px,90%)] -translate-x-1/2 gap-2">
              {pending.map((p) => (
                <Card key={p.id} size="sm" className="shadow-lg ring-violet-400 dark:ring-violet-700">
                  <CardHeader>
                    <CardTitle className="text-sm font-normal">
                      <strong>{p.proposedBy}</strong>{t(" propose d'exécuter ")}<strong>« {t(cd.cards.get(p.trigger)?.label ?? p.trigger)} »</strong>
                    </CardTitle>
                    <CardDescription>{p.reason}</CardDescription>
                  </CardHeader>
                  {!!p.payload && Object.keys(p.payload as object).length > 0 && (
                    <CardContent>
                      <pre className="sample">{JSON.stringify(p.payload, null, 2)}</pre>
                    </CardContent>
                  )}
                  <CardFooter className="gap-2">
                    <Button size="sm" onClick={() => api.decideProposal(project.id, p.id, true).catch(fail)}>{t("Approuver et exécuter")}</Button>
                    <Button size="sm" variant="outline" onClick={() => api.decideProposal(project.id, p.id, false).catch(fail)}>{t("Refuser")}</Button>
                  </CardFooter>
                </Card>
              ))}
            </div>
          )}
        </div>

        {!readonly && selectedCard && (
          <CardInspector palette={palette}
            cd={cd}
            card={selectedCard}
            catalog={catalog}
            projectId={project.id}
            live={live[`card:${selectedCard.id}`] as CardLive | undefined}
            bounds={live[`bounds:${selectedCard.id}`] as BoundsLive | undefined}
            run={live[`card:${selectedCard.id}`] ? runsLive[(live[`card:${selectedCard.id}`] as CardLive).runId] : undefined}
            onRun={run}
            onError={fail}
          />
        )}
        {!readonly && selectedZone && (
          <ZoneInspector cd={cd} zone={selectedZone} activity={activity.get(selectedZone.id)!} catalog={catalog} onRun={run} onStop={stop} />
        )}
      </div>
    </div>
  );
}
