import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLinkIcon, EyeOffIcon, Maximize2Icon, Minimize2Icon, SendIcon, VideoIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type BotEvent } from "./api";
import { t } from "@/i18n";

// Caméras du bot (prismarine-viewer, servies par bot/) : derrière le bot ou à la première personne.
const VIEWS = {
  behind: { label: t("Derrière"), url: import.meta.env.VITE_BOT_CAMERA_BEHIND ?? "http://localhost:3008" },
  first: { label: t("1re personne"), url: import.meta.env.VITE_BOT_CAMERA_FIRST ?? "http://localhost:3007" },
} as const;
type View = keyof typeof VIEWS;
type Size = "hidden" | "mini" | "max";
type Mode = "act" | "program";
type Line = { time: string; who: "me" | "agent" | "error" | "step"; label?: string; text: string };

// Ce que fait le bot (ordres reçus, réponses, étapes) relu toutes les 2 s : une lecture, sans modèle.
const POLL_MS = 2000;
const SENDERS: Record<string, string> = { "MCP client": "School Agent" };
const toLine = (e: BotEvent): Line => ({
  time: e.time,
  who: e.type === "you" ? "me" : e.type === "error" || /^Failed:/.test(e.text) ? "error" : e.type === "bot" ? "agent" : "step",
  label: e.type === "you" ? (SENDERS[e.who ?? ""] ?? e.who) : undefined,
  text: e.text,
});
const now = () => new Date().toISOString();

const MODES: Record<Mode, { label: string; help: string }> = {
  act: { label: t("Agir"), help: t("L'agent agit dans le jeu ; ses actions s'ajoutent en cartes, dans une zone nommée d’après votre message.") },
  program: { label: t("Programmer"), help: t("L'agent pose les cartes dans une zone nommée d’après votre message, sans agir ; lancez la zone ensuite.") },
};

const saved = <T extends string>(key: string, ok: readonly T[], fallback: T): T => {
  const v = localStorage.getItem(key) as T | null;
  return v && ok.includes(v) ? v : fallback;
};

/** Caméra du bot sur le canevas : masquée, en petit, ou en grand avec le chat de l'agent. */
export function BotCamera({ projectId, readonly }: { projectId: string; readonly: boolean }) {
  const [size, setSize] = useState<Size>(() => saved("school-agent.camera", ["hidden", "mini", "max"] as const, "mini"));
  const [view, setView] = useState<View>(() => saved("school-agent.camera.view", ["behind", "first"] as const, "behind"));
  const [mode, setMode] = useState<Mode>("program");
  const [events, setEvents] = useState<BotEvent[]>([]);
  const [notes, setNotes] = useState<Line[]>([]); // ce que seule la page sait : cartes ajoutées, bot injoignable
  const [offline, setOffline] = useState<string>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const refresh = useCallback(
    () =>
      api.botActivity(projectId).then(
        (r) => {
          setEvents(r.events);
          setOffline(undefined);
        },
        (e) => setOffline(t(e instanceof Error ? e.message : String(e))),
      ),
    [projectId],
  );
  useEffect(() => {
    if (size !== "max") return;
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [size, refresh]);
  const lines = useMemo(
    () => [...events.filter((e) => e.text).map(toLine), ...notes].sort((a, b) => a.time.localeCompare(b.time)),
    [events, notes],
  );
  useEffect(() => {
    // scrollIntoView peut renvoyer une promesse : rien ne doit sortir de l'effet.
    void end.current?.scrollIntoView({ block: "end" });
  }, [lines]);

  const resize = (s: Size) => {
    setSize(s);
    localStorage.setItem("school-agent.camera", s);
  };
  const pick = (v: View) => {
    setView(v);
    localStorage.setItem("school-agent.camera.view", v);
  };
  async function send() {
    const message = text.trim();
    if (!message || busy) return;
    setText("");
    setBusy(true);
    setTimeout(() => void refresh(), 300); // l'ordre apparaît dès que le bot l'a reçu
    try {
      const r = await api.chat(projectId, message, mode);
      const cards = r.added ? t("{0} carte{1} ajoutée{2}{3}", r.added, r.added > 1 ? "s" : "", r.added > 1 ? "s" : "", r.zone ? ` dans la zone « ${r.zone} »` : "") : "";
      const tokens = r.tokens ? `${r.tokens} tokens` : "";
      const note = [cards, tokens].filter(Boolean).join(" · ");
      if (note) setNotes((n) => [...n, { time: now(), who: "step", text: note }]);
    } catch (e) {
      setNotes((n) => [...n, { time: now(), who: "error", text: t(e instanceof Error ? e.message : String(e)) }]);
    } finally {
      setBusy(false);
      void refresh();
    }
  }

  if (size === "hidden")
    return (
      <Button size="sm" variant="outline" className="absolute top-3 right-3 z-10" onClick={() => resize("mini")}>
        <VideoIcon />{t(" Caméra du bot")}</Button>
    );

  const bar = (
    <div className="flex items-center gap-1 border-b px-2 py-1">
      <VideoIcon className="size-3.5 text-muted-foreground" />
      <span className="mr-auto text-xs font-medium">{t("Caméra du bot")}</span>
      {(Object.keys(VIEWS) as View[]).map((v) => (
        <Button key={v} size="sm" variant={v === view ? "secondary" : "ghost"} className="h-6 px-2 text-xs" onClick={() => pick(v)}>
          {VIEWS[v].label}
        </Button>
      ))}
      <Button asChild size="icon" variant="ghost" className="size-6" title={t("Ouvrir cette caméra dans un onglet du navigateur")}>
        <a href={VIEWS[view].url} target="_blank" rel="noopener noreferrer" aria-label={t("Ouvrir la caméra dans un onglet")}>
          <ExternalLinkIcon />
        </a>
      </Button>
      {size === "mini" ? (
        <Button size="icon" variant="ghost" className="size-6" onClick={() => resize("max")} title={t("Agrandir, avec le chat de l'agent")}>
          <Maximize2Icon />
        </Button>
      ) : (
        <Button size="icon" variant="ghost" className="size-6" onClick={() => resize("mini")} title={t("Réduire")}>
          <Minimize2Icon />
        </Button>
      )}
      <Button size="icon" variant="ghost" className="size-6" onClick={() => resize("hidden")} title={t("Masquer la caméra")}>
        <EyeOffIcon />
      </Button>
    </div>
  );
  const camera = <iframe key={view} src={VIEWS[view].url} title={t("Caméra du bot")} className="h-full w-full border-0 bg-black" />;

  if (size === "mini")
    return (
      <div className="absolute top-3 right-3 z-10 w-80 overflow-hidden rounded-lg border bg-card shadow-lg">
        {bar}
        <div className="aspect-video">{camera}</div>
      </div>
    );

  return (
    <div className="absolute inset-3 z-20 flex flex-col overflow-hidden rounded-lg border bg-card shadow-xl">
      {bar}
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1">{camera}</div>
        <aside className="flex w-96 flex-col border-l">
          <div className="flex items-center gap-1 border-b p-2">
            {(Object.keys(MODES) as Mode[]).map((m) => (
              <Button key={m} size="sm" variant={m === mode ? "secondary" : "ghost"} onClick={() => setMode(m)} title={MODES[m].help}>
                {MODES[m].label}
              </Button>
            ))}
          </div>
          <p className="border-b px-3 py-2 text-xs text-muted-foreground">{MODES[mode].help}</p>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3 text-sm">
            {lines.length === 0 && <p className="text-muted-foreground">{t("Écrivez à l'agent, par exemple « coupe 3 bûches d'épicéa ».")}</p>}
            {offline && <p className="text-xs text-destructive">{t("Bot injoignable : ")}{offline}</p>}
            {lines.map((l, i) =>
              l.who === "step" ? (
                <p key={i} className="px-1 text-xs text-muted-foreground">{l.text}</p>
              ) : (
                <div key={i} className={l.who === "me" ? "ml-8 rounded-lg bg-primary px-3 py-2 text-primary-foreground" : l.who === "error" ? "mr-8 rounded-lg border border-destructive/50 px-3 py-2 text-destructive" : "mr-8 rounded-lg bg-muted px-3 py-2"}>
                  {l.label && <span className="block text-[10px] opacity-70">{l.label}</span>}
                  {l.text}
                </div>
              ),
            )}
            {busy && <div className="mr-8 rounded-lg bg-muted px-3 py-2 text-muted-foreground">{t("L'agent travaille…")}</div>}
            <div ref={end} />
          </div>
          <form
            className="flex gap-2 border-t p-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={readonly ? t("Lecture seule") : t("Message à l'agent")} disabled={readonly || busy} maxLength={500} aria-label={t("Message à l'agent")} />
            <Button type="submit" size="icon" disabled={readonly || busy || !text.trim()} title={t("Envoyer")}>
              <SendIcon />
            </Button>
          </form>
        </aside>
      </div>
    </div>
  );
}
