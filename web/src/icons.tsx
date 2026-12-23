// Icônes reprises des maquettes Penpot (traits 24×24).
const PATHS: Record<string, string> = {
  data: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  compute: "M7 7h10v10H7zM9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4",
  agent: "M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z",
  flow: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9",
  out: "M4 12h12M12 6l6 6-6 6M20 4v16",
  trigger: "M13 2L4 14h7l-1 8 9-12h-7z",
  human: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-6 8-6s8 2 8 6",
  tool: "M14.5 6.5l3-3a4.5 4.5 0 0 1-6 6L5 16a2 2 0 1 0 3 3l6.5-6.5a4.5 4.5 0 0 1 6-6l-3 3z",
  queue: "M4 6h16M4 12h16M4 18h10",
  api: "M8 8l-4 4 4 4M16 8l4 4-4 4M14 5l-4 14",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5",
  check: "M4 12l5 5L20 6",
  play: "M7 4l13 8-13 8z",
  stop: "M6 6h12v12H6z",
  lock: "M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3",
  plus: "M12 5v14M5 12h14",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  mail: "M3 6h18v12H3zM3 7l9 6 9-6",
  folder: "M3 6h6l2 2h10v11H3z",
  pencil: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  code: "M8 8l-4 4 4 4M16 8l4 4-4 4",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9c-2.4-2.5-3.6-5.5-3.6-9S9.6 5.5 12 3z",
  plug: "M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5",
  cloud: "M7 18a4 4 0 0 1-.6-8A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z",
  rocket: "M5 15c-1.5 1.5-2 5-2 5s3.5-.5 5-2M9 15l-3-3c1-4 4.5-8 12-9-1 7.5-5 11-9 12zM15 9a1.5 1.5 0 1 0 0-.01",
};

/** Icône d'un type de service : base de données, application en ligne, serveur MCP. */
export function serviceIcon(kind: string) {
  return kind === "postgres" || kind === "mysql" ? "data" : kind === "mcp" ? "plug" : kind === "openapi" ? "globe" : kind === "smtp" ? "mail" : kind === "s3" ? "folder" : kind === "cloud" ? "cloud" : kind === "app" ? "plug" : "data";
}

/** Icône et couleur d'une carte de service, d'après l'opération (lire, ajouter, modifier, supprimer…). */
export function operationIcon(capabilityId: string, access?: string): { icon: string; color: string } {
  const read = { color: "#2457C5" }, write = { color: "#B4472B" };
  const [scope, op, method] = [capabilityId.split(":")[0], capabilityId.split(":")[1] ?? "", (capabilityId.split(":")[1] ?? "").split(" ")[0]];
  if (scope === "db") {
    if (op === "sql") return { icon: "code", ...read };
    if (op === "read") return { icon: "search", ...read };
    if (op === "insert") return { icon: "plus", ...write };
    if (op === "update") return { icon: "pencil", ...write };
    if (op === "delete") return { icon: "trash", ...write };
  }
  if (scope === "paths") {
    if (method === "GET" || method === "HEAD") return { icon: "search", ...read };
    if (method === "POST") return { icon: "plus", ...write };
    if (method === "PUT" || method === "PATCH") return { icon: "pencil", ...write };
    if (method === "DELETE") return { icon: "trash", ...write };
  }
  if (scope === "mail") return { icon: "mail", ...write };
  if (scope === "files") {
    if (op === "list") return { icon: "folder", ...read };
    if (op === "get") return { icon: "search", ...read };
    if (op === "put") return { icon: "plus", ...write };
    if (op === "delete") return { icon: "trash", ...write };
  }
  if (scope === "infra") {
    if (op === "plan") return { icon: "search", ...read };
    if (op === "destroy") return { icon: "trash", ...read };
    if (op === "state") return { icon: "cloud", ...read };
    if (op === "apply") return { icon: "rocket", ...write };
  }
  if (["slack", "github", "gmail", "notion"].includes(scope)) {
    if (op === "send") return { icon: scope === "gmail" ? "mail" : "out", ...write };
    if (op === "create_issue" || op === "create") return { icon: "plus", ...write };
    if (op === "comment") return { icon: "pencil", ...write };
    if (op === "read" || op === "history" || op === "query") return { icon: "data", ...read };
    return { icon: "search", ...read };
  }
  if (scope === "webhooks") return { icon: "trigger", color: "#9A6406" };
  if (scope === "tool") return { icon: "tool", ...(access === "read" ? read : write) };
  return { icon: "data", ...(access === "write" ? write : read) };
}

export function Icon({ name, size = 16, color = "currentColor" }: { name: string; size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name] ?? PATHS.compute} />
    </svg>
  );
}

export const FAMILY_COLOR: Record<string, string> = {
  trigger: "#9A6406",
  minecraft: "#3D7A2E",
  data: "#2457C5",
  compute: "#0E7C86",
  agent: "#6A3FC4",
  logic: "#5E6068",
  output: "#0B7A5C",
  automation: "#B4372E",
};
