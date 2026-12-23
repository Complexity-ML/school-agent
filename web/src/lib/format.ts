import { locale, t } from "@/i18n";
/** Libellés et dates communs aux écrans. */
export const RUN_STATUS: Record<string, string> = {
  running: t("En cours"),
  ok: t("Réussie"),
  error: t("Erreur"),
  incident: t("Incident"),
  stopped: t("Arrêtée"),
  waiting: t("En attente"),
  refused: t("Refusée"),
};

export type Tone = "ok" | "error" | "warn" | "busy" | "muted";

export const RUN_TONE: Record<string, Tone> = {
  running: "busy",
  ok: "ok",
  error: "error",
  incident: "error",
  stopped: "muted",
  waiting: "warn",
  refused: "muted",
};

export const TONE_CLASS: Record<Tone, string> = {
  ok: "border-emerald-600/30 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400",
  error: "border-destructive/30 bg-destructive/10 text-destructive",
  warn: "border-amber-600/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  busy: "border-blue-600/30 bg-blue-600/10 text-blue-700 dark:text-blue-400",
  muted: "border-border bg-muted text-muted-foreground",
};

const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

/** « il y a 5 minutes », « hier »… */
export function ago(date: string | number | null | undefined): string {
  if (!date) return "—";
  const d = typeof date === "number" ? date : new Date(date).getTime();
  const s = Math.round((d - Date.now()) / 1000);
  const abs = Math.abs(s);
  if (abs < 45) return t("à l'instant");
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(s / 86400), "day");
  return new Date(d).toLocaleDateString(locale);
}

export const ROLE_LABEL = { owner: t("Propriétaire"), admin: t("Admin"), editor: t("Éditeur"), reader: t("Lecteur") } as const;
