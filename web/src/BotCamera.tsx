import { useState } from "react";
import { EyeOffIcon, VideoIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

// Caméras du bot (prismarine-viewer, servies par bot/) : derrière le bot ou à la première personne.
const VIEWS = {
  behind: { label: "Derrière", url: import.meta.env.VITE_BOT_CAMERA_BEHIND ?? "http://localhost:3008" },
  first: { label: "1re personne", url: import.meta.env.VITE_BOT_CAMERA_FIRST ?? "http://localhost:3007" },
} as const;
type View = keyof typeof VIEWS;

/** Petite caméra du bot, posée sur le canevas. Le choix (vue, masquée) est gardé dans le navigateur. */
export function BotCamera() {
  const [open, setOpen] = useState(() => localStorage.getItem("school-agent.camera") !== "hidden");
  const [view, setView] = useState<View>(() => (localStorage.getItem("school-agent.camera.view") === "first" ? "first" : "behind"));
  const show = (v: boolean) => {
    setOpen(v);
    localStorage.setItem("school-agent.camera", v ? "shown" : "hidden");
  };
  const pick = (v: View) => {
    setView(v);
    localStorage.setItem("school-agent.camera.view", v);
  };
  if (!open)
    return (
      <Button size="sm" variant="outline" className="absolute top-3 right-3 z-10" onClick={() => show(true)}>
        <VideoIcon /> Caméra du bot
      </Button>
    );
  return (
    <div className="absolute top-3 right-3 z-10 w-80 overflow-hidden rounded-lg border bg-card shadow-lg">
      <div className="flex items-center gap-1 border-b px-2 py-1">
        <VideoIcon className="size-3.5 text-muted-foreground" />
        <span className="mr-auto text-xs font-medium">Caméra du bot</span>
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <Button key={v} size="sm" variant={v === view ? "secondary" : "ghost"} className="h-6 px-2 text-xs" onClick={() => pick(v)}>
            {VIEWS[v].label}
          </Button>
        ))}
        <Button size="icon" variant="ghost" className="size-6" onClick={() => show(false)} title="Masquer la caméra">
          <EyeOffIcon />
        </Button>
      </div>
      <iframe key={view} src={VIEWS[view].url} title="Caméra du bot" className="aspect-video w-full border-0 bg-black" />
    </div>
  );
}
