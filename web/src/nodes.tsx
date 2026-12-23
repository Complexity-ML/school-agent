import { memo } from "react";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import { MinusIcon, PlusIcon, SquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Catalog } from "./api";
import { FAMILY_COLOR, Icon, operationIcon } from "./icons";
import type { CardInstance } from "./types/generated/CardInstance";
import type { CardKind } from "./types/generated/CardKind";
import type { PortSpec } from "./types/generated/PortSpec";
import { cardQuota, type ZoneActivity } from "./zones";
import type { Zone } from "./types/generated/Zone";
import type { BoundsLive, CardLive } from "./collab";
import { t } from "@/i18n";

export type CardNodeData = {
  card: CardInstance;
  kind: CardKind;
  portColor: Catalog["portTypes"];
  live?: CardLive;
  bounds?: BoundsLive;
  onDecide?: (cardId: string, runId: string, approved: boolean) => void;
  /** Aucun fil n'y mène : le plan ne la jouera pas. */
  cutOff?: boolean;
  onQuota?: (cardId: string, value: number) => void;
};
export type ZoneNodeData = {
  zone: Zone;
  summary: boolean;
  activity: ZoneActivity;
  /** Cartes de la zone que le ping n'atteint pas. */
  silent: number;
  onStop?: (zoneId: string) => void;
  onResize: (id: string, r: { x: number; y: number; width: number; height: number }) => void;
};

export const STATUS_LABEL: Record<string, string> = {
  running: t("En cours"),
  ok: "OK",
  error: t("Erreur"),
  incident: t("Incident"),
  waiting: t("En attente"),
  refused: t("Refusé"),
  stopped: t("Arrêté"),
  skipped: t("Ignoré"),
};

function BoundsView({ card, bounds }: { card: CardInstance; bounds?: BoundsLive }) {
  const fromConfig = String(card.config.tiers ?? "1, 10, tous")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const tiers = bounds?.tiers?.length ? bounds.tiers : fromConfig;
  const st = bounds?.state;
  return (
    <div className="bounds">
      <div className="tiers">
        {tiers.map((t, i) => (
          <span key={i} className={`tier ${st && st.tier === i ? "on" : ""} ${st && i < st.tier ? "past" : ""}`}>
            {t}
          </span>
        ))}
      </div>
      <div className="bounds-stats">
        <span title={t("Séquences réussies au total")}>{t("Confiance ")}{st?.confidence ?? 0}</span>
        <span className={st?.incidents ? "bad" : ""}>{t("Incidents ")}{st?.incidents ?? 0}</span>
        {bounds && (
          <span>
            {bounds.processed}{t(" traités · ")}{bounds.remaining}{t(" restants")}</span>
        )}
      </div>
      {st?.needsApproval && <div className="bounds-human">{t("Validation humaine requise")}</div>}
    </div>
  );
}
export type CardNode = Node<CardNodeData, "card">;
export type ZoneNode = Node<ZoneNodeData, "zone">;

const isTool = (p: PortSpec) => p.port_type === "tool";
const colorOf = (ports: Catalog["portTypes"], t: string) => ports.find((p) => p.id === t)?.color ?? "#888";

export const CardNodeView = memo(({ data, selected }: NodeProps<CardNode>) => {
  const { card, kind, portColor, live, bounds, onDecide, onQuota, cutOff } = data;
  const quota = onQuota && cardQuota(card);
  const op = card.kind.startsWith("source_") && typeof card.config.capabilityId === "string" ? operationIcon(card.config.capabilityId, card.kind === "source_write" ? "write" : "read") : undefined;
  const fam = op?.color ?? FAMILY_COLOR[kind.family] ?? "#5E6068";
  const inputs = kind.inputs.filter((p) => !isTool(p));
  const outputs = kind.outputs.filter((p) => !isTool(p));
  const rows = Math.max(inputs.length, outputs.length, 1);
  const status = live?.status;
  return (
    <div className={`card ${selected ? "selected" : ""} ${status ? "st-" + status : ""}`} style={{ minHeight: 64 + rows * 4 }}>
      <div className="card-head">
        <span className="card-icon" style={{ background: fam }}>
          <Icon name={op?.icon ?? kind.icon} size={14} color="#fff" />
        </span>
        <div className="card-titles">
          <div className="card-title">{t(card.label)}</div>
          <div className="card-kind">{t(kind.label)}{card.config.receive === true ? t(" · réception activée") : ""}</div>
        </div>
        {kind.writes_externally && (
          <span className="lock" title={t("Écrit vers l’extérieur : validation humaine")}>
            <Icon name="lock" size={11} />
          </span>
        )}
      </div>
      {kind.beta && <span className="beta-tag corner">{t("bêta")}</span>}
      {quota && (
        <div className="nodrag mt-1.5 flex items-center gap-1.5 pl-9 text-xs" role="group" aria-label={t("Quantité visée")}>
          <Button size="icon-xs" variant="outline" aria-label={t("Moins")} onClick={() => onQuota(card.id, quota.value - 1)}><MinusIcon /></Button>
          <strong className="min-w-6 text-center tabular-nums">{quota.value}</strong>
          <Button size="icon-xs" variant="outline" aria-label={t("Plus")} onClick={() => onQuota(card.id, quota.value + 1)}><PlusIcon /></Button>
        </div>
      )}
      {kind.id === "bounds" && <BoundsView card={card} bounds={bounds} />}
      {cutOff && <p className="mt-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">{t("Non reliée : elle ne sera pas jouée")}</p>}
      {live && !cutOff && (
        <div className={`card-status ${status}`} title={t(live.message)}>
          <strong>{STATUS_LABEL[live.status] ?? live.status}</strong> {t(live.message)}
        </div>
      )}
      {status === "waiting" && live && !live.message.startsWith("Contrôle qualité du lot") && onDecide && (
        <div className="nodrag mt-2 flex gap-1.5">
          <Button size="xs" onClick={() => onDecide(card.id, live.runId, true)}>{t("Valider")}</Button>
          <Button size="xs" variant="outline" onClick={() => onDecide(card.id, live.runId, false)}>{t("Refuser")}</Button>
        </div>
      )}
      {/* Comme dans n8n, les outils se branchent sous l'agent, par le haut des cartes prêtées. */}
      {kind.inputs.filter(isTool).map((p) => (
        <Handle key={p.id} id={p.id} type="target" position={Position.Bottom} title={t(p.label)} style={{ borderColor: colorOf(portColor, p.port_type) }} className="port port-in port-tool">
          <span className="port-label">{t(p.label)}</span>
        </Handle>
      ))}
      {kind.outputs.filter(isTool).map((p) => (
        <Handle key={p.id} id={p.id} type="source" position={Position.Top} title={t(p.label)} style={{ background: colorOf(portColor, p.port_type) }} className="port port-out port-tool" />
      ))}
      {inputs.map((p, i) => (
        <Handle
          key={p.id}
          id={p.id}
          type="target"
          position={Position.Left}
          title={`${t(p.label)} (${p.port_type})`}
          style={{ top: `${((i + 1) / (inputs.length + 1)) * 100}%`, borderColor: colorOf(portColor, p.port_type) }}
          className="port port-in"
        />
      ))}
      {outputs.map((p, i) => (
        <Handle
          key={p.id}
          id={p.id}
          type="source"
          position={Position.Right}
          title={`${t(p.label)} (${p.port_type})`}
          style={{ top: `${((i + 1) / (outputs.length + 1)) * 100}%`, background: colorOf(portColor, p.port_type) }}
          className="port port-out"
        >
          {outputs.length > 1 && <span className="port-label">{t(p.label)}</span>}
        </Handle>
      ))}
    </div>
  );
});

export const ZoneNodeView = memo(({ id, data, selected }: NodeProps<ZoneNode>) => {
  const { zone, summary, activity, silent, onStop, onResize } = data;
  const { running, state, errors, waiting, members } = activity;
  const count = members.length;
  return (
    <div className={`zone ${zone.paused ? "paused" : ""} ${summary ? "summary" : ""} ${selected ? "selected" : ""}`} style={{ "--zone": zone.color } as React.CSSProperties}>
      {!summary && (
        <NodeResizer
          isVisible={!!selected}
          minWidth={200}
          minHeight={140}
          color="var(--foreground)"
          onResizeEnd={(_, r) => onResize(id, r)}
        />
      )}
      <div className="zone-head">
        <span className="zone-label">{t(zone.label)}</span>
        {!summary && <span className={`zone-state ${errors || silent ? "alert" : waiting ? "waiting" : ""}`}>{silent ? t("Pas de réponse : {0} carte(s) coupée(s)", silent) : state}</span>}
        <span className="zone-right">
          {onStop && running > 0 && (
            <Button
              size="xs"
              variant="destructive"
              className="nodrag"
              onClick={(e) => {
                e.stopPropagation();
                onStop(zone.id);
              }}
              title={t("Arrêter les flux entiers dont le plan inclut cette zone")}
            >
              <SquareIcon />{t(" Arrêter")}</Button>
          )}
        </span>
      </div>
      {summary && (
        <div className="zone-summary">
          <div>{count}{t(" carte")}{count > 1 ? "s" : ""}</div>
          <div className={running ? "health busy" : "health"}>{state}</div>
        </div>
      )}
      {/* Toujours rendues pour que React Flow les mesure ; visibles seulement au niveau Zones. */}
      <Handle type="target" position={Position.Left} id="in" isConnectable={false} className={`port zone-port ${summary ? "" : "off"}`} />
      <Handle type="source" position={Position.Right} id="out" isConnectable={false} className={`port zone-port ${summary ? "" : "off"}`} />
    </div>
  );
});
