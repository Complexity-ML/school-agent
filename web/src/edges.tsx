import { memo } from "react";
import { BaseEdge, getBezierPath, type Edge, type EdgeProps } from "@xyflow/react";
import { t } from "@/i18n";

export type TypedEdgeData = { color: string; subscription?: boolean; tool?: boolean; live: boolean; bundle?: number; items?: number };
export type TypedEdge = Edge<TypedEdgeData, "typed">;

/** Fil typé : couleur du type de donnée, paquets animés quand des données viennent d'y passer. */
export const TypedEdgeView = memo((props: EdgeProps<TypedEdge>) => {
  const { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected } = props;
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const color = data?.color ?? "#999";
  const width = data?.bundle ? Math.min(2 + data.bundle * 1.5, 9) : 2.2;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        style={{ stroke: color, strokeDasharray: data?.subscription || data?.tool ? "6 5" : undefined, strokeWidth: selected ? width + 1.5 : width, opacity: data?.bundle ? 0.7 : 1 }}
        label={data?.bundle && data.bundle > 1 ? t("{0} fils", data.bundle) : data?.live && data.items && data.items > 1 ? t("{0} éléments", data.items) : undefined}
        labelX={lx}
        labelY={ly}
        labelStyle={{ fontSize: 11, fontWeight: 600, fill: color }}
        labelBgStyle={{ fill: "var(--card)" }}
        labelBgPadding={[6, 3]}
        labelBgBorderRadius={8}
      />
      {data?.live &&
        [0, 0.55, 1.1].map((begin) => (
          <circle key={begin} r={4.5} fill={color} style={{ stroke: "var(--card)" }} strokeWidth={2}>
            <animateMotion dur="1.65s" repeatCount="indefinite" begin={`${begin}s`} path={path} />
          </circle>
        ))}
    </>
  );
});
