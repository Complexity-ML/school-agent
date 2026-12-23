import { quotaPatch, zoneQuota, type ZoneActivity } from "./zones";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDownIcon, PlayIcon, RotateCcwIcon, SquareIcon, Trash2Icon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field as UiField, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api, type Palette, type Review, type Catalog } from "./api";
import type { BoundsLive, CanvasDoc, CardLive, RunEntry } from "./collab";
import { suggestions } from "./bindings";
import { STATUS_LABEL } from "./nodes";
import { FAMILY_COLOR, Icon, operationIcon } from "./icons";
import type { CardInstance } from "./types/generated/CardInstance";
import type { ConfigField } from "./types/generated/ConfigField";
import type { Zone } from "./types/generated/Zone";

const ZONE_COLORS = ["#EAF0FB", "#E7F4EF", "#F1ECFB", "#FBF1E4", "#FBEDEF", "#F1EFE8"];
/** Radix Select n'accepte pas la valeur vide : on la représente par ce marqueur. */
const NONE = "__none";

function Panel({ children }: { children: ReactNode }) {
  return (
    <aside className="w-80 shrink-0 border-l bg-background">
      <ScrollArea className="h-full">
        <div className="grid gap-3 p-4 text-sm">{children}</div>
      </ScrollArea>
    </aside>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="mt-3 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{children}</h3>;
}

function Note({ children, warn }: { children: ReactNode; warn?: boolean }) {
  return warn ? (
    <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
      <AlertDescription className="text-inherit">{children}</AlertDescription>
    </Alert>
  ) : (
    <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>
  );
}

function Choice({
  value,
  onChange,
  options,
  none,
  placeholder,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  none?: string;
  placeholder?: string;
  label?: string;
}) {
  return (
    <Select value={value === "" ? (none ? NONE : undefined) : value} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
      <SelectTrigger className="w-full" aria-label={label}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {none && <SelectItem value={NONE}>{none}</SelectItem>}
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ConfigInput({ field, value, onChange }: { field: ConfigField; value: unknown; onChange: (v: unknown) => void }) {
  const k = field.kind;
  switch (k.type) {
    case "select":
      return (
        <Choice
          label={field.label}
          value={String(value)}
          onChange={onChange}
          options={k.options.map((o) => ({
            value: o.value,
            label: o.label,
          }))}
        />
      );
    case "number":
      return <Input type="number" value={Number(value)} onChange={(e) => onChange(Number(e.target.value))} />;
    case "bool":
      return <Switch checked={Boolean(value)} onCheckedChange={onChange} aria-label={field.label} />;
    case "long_text":
      return <Textarea rows={4} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />;
    case "code":
      return <Textarea className="font-mono text-xs" rows={8} spellCheck={false} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />;
    case "secret":
      return <Input type="password" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />;
    default:
      return <Input value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />;
  }
}

/** Menu d'insertion d'une donnée venue des blocs en amont. */
function InsertData({ label, items, onPick, onReset }: { label: string; items: [string, string][]; onPick: (key: string) => void; onReset?: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="xs" className="justify-self-start text-blue-600 dark:text-blue-400">
          {label} <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 max-w-80 overflow-y-auto">
        {onReset && (
          <>
            <DropdownMenuItem onSelect={onReset}>Rétablir la valeur par défaut</DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {items.length === 0 && <DropdownMenuItem disabled>Exécutez le flux pour découvrir les champs</DropdownMenuItem>}
        {items.map(([key, l]) => (
          <DropdownMenuItem key={key} onSelect={() => onPick(key)}>
            <span className="truncate">{l}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const EVENT_LABEL: Record<string, string> = {
  success: "Séquence réussie",
  promoted: "Palier supérieur",
  incident: "Incident",
  demoted: "Palier inférieur",
  human_required: "Validation humaine requise",
  human_approved: "Validé par un humain",
};

/** Réglages visibles selon la fréquence choisie. */
function scheduleShows(freq: string, key: string) {
  if (key === "minutes") return freq === "minutes";
  if (key === "heure") return freq === "jour" || freq === "semaine";
  if (key === "jour") return freq === "semaine";
  if (key === "cron") return freq === "cron";
  return key !== "input_path";
}

/** Adresse secrète de la carte « Appel entrant ». */
function HookAddress({ projectId, cardId, onError }: { projectId: string; cardId: string; onError: (e: unknown) => void }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    api.hook(projectId, cardId).then((r) => setUrl(r.url)).catch(onError);
  }, [projectId, cardId, onError]);
  const create = () => api.newHook(projectId, cardId).then((r) => setUrl(r.url)).catch(onError);
  return (
    <>
      <Heading>Adresse de réception</Heading>
      {url ? (
        <>
          <pre className="sample break-all whitespace-pre-wrap">{url}</pre>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => void navigator.clipboard.writeText(url)}>Copier</Button>
            <Button variant="ghost" size="sm" onClick={create}>Changer d’adresse</Button>
          </div>
          <Note>Donnez cette adresse au logiciel qui doit prévenir School Agent. Il envoie ses données (JSON ou formulaire) en POST, et le flux démarre. Gardez-la secrète : qui la connaît peut lancer le flux. « Changer d’adresse » désactive l’ancienne.</Note>
        </>
      ) : url === null ? (
        <Button size="sm" onClick={create}>Créer l’adresse</Button>
      ) : null}
    </>
  );
}

const RUN_TONE: Record<string, string> = {
  ok: "border-emerald-300 dark:border-emerald-900",
  error: "border-destructive/60",
  incident: "border-destructive/60",
  waiting: "border-amber-300 dark:border-amber-900",
  running: "border-blue-300 dark:border-blue-900",
};

function BatchReviews({project,card}:{project:string;card:string}){
 const [rows,setRows]=useState<Review[]>([]);
 const [error,setError]=useState("");
 useEffect(()=>{
   let active=true;
   const refresh=()=>api.reviews(project).then(list=>{if(active)setRows(list.filter(r=>r.cardId===card))}).catch(e=>{if(active)setError(String(e))});
   void refresh();
   const t=setInterval(refresh,3000);
   return ()=>{active=false;clearInterval(t)};
 },[project,card]);
 return <>{error && <Note warn>{error}</Note>}
 {rows.slice(0,8).map(r=><div key={r.id} className="space-y-2 rounded-md border p-3 text-xs">
    <strong>Lot {r.batch} · {r.evidence.size} éléments · palier {r.evidence.tier}</strong>
    <p>{r.evidence.checks.map(v=>v.processed+" vérifiés, "+v.errors+" erreur(s)").join(" · ")} · {r.evidence.remaining} restants</p>
    {r.recommendation && <p>Avis · {r.recommendation.reason}</p>}
    {r.pending?<div className="flex flex-wrap gap-2">
      {["continue","stop"].map(action=><Button key={action} size="sm" variant="outline" onClick={async()=>{
        try{await api.review(project,r.id,action);setRows(old=>old.filter(x=>x.id!==r.id));setError("")}catch(e){setError(String(e))}
      }}>{action==="continue"?"Valider":"Arrêter"}</Button>)}
    </div>:<p>{r.decision??"Terminé"} · {r.reason}</p>}
 </div>)}</>
}

export function CardInspector({
  palette,
  cd,
  card,
  catalog,
  projectId,
  live,
  bounds,
  run,
  onRun,
  onError,
}: {
  cd: CanvasDoc;
  palette?:Palette;
  card: CardInstance;
  catalog: Catalog;
  projectId: string;
  live?: CardLive;
  bounds?: BoundsLive;
  run?: RunEntry;
  onRun: (triggerId: string) => void;
  onError: (e: unknown) => void;
}) {
  const kind = catalog.cards.find((c) => c.id === card.kind);
  if (!kind) return <Panel><Note warn>Cette carte n’existe plus dans School Agent. Supprimez-la du projet.</Note></Panel>;
  const source=palette?.sources.find(s=>s.id===card.config.environmentId);
  const capability=source?.cards.find(c=>c.config.capabilityId===card.config.capabilityId);
  const paths = suggestions(cd, card);
  const patch = (key: string, value: unknown) => cd.patchCard(card.id, { config: { ...card.config, [key]: value } });
  const color = (t: string) => catalog.portTypes.find((p) => p.id === t);
  const op = card.kind.startsWith("source_") && typeof card.config.capabilityId === "string" ? operationIcon(card.config.capabilityId, card.kind === "source_write" ? "write" : "read") : undefined;
  return (
    <Panel>
      <div className="flex items-center gap-3">
        <span className="card-icon big" style={{ background: op?.color ?? FAMILY_COLOR[kind.family] }}>
          <Icon name={op?.icon ?? kind.icon} size={18} color="#fff" />
        </span>
        <div className="min-w-0 flex-1">
          <Input
            aria-label="Nom de la carte"
            className="h-8 border-transparent px-1.5 text-base font-semibold shadow-none hover:border-input focus-visible:border-ring"
            value={card.label}
            onChange={(e) => cd.patchCard(card.id, { label: e.target.value })}
          />
          <div className="px-1.5 text-xs text-muted-foreground">
            {kind.label} {kind.beta && <span className="beta-tag">bêta</span>}
          </div>
        </div>
      </div>
      <Note>{kind.description}</Note>
      {card.kind.startsWith("source_") && (capability?.kind===card.kind ?
        <Note>{source?.name} · {capability.mode} {capability.fields?.join(", ")}</Note> :
        <Note warn>Source ou opération indisponible. Vérifiez les associations du projet.</Note>)}
      {card.kind==="bounds" && <BatchReviews project={projectId} card={card.id}/>}

      <Heading>Entrées et sorties</Heading>
      <ul className="grid gap-1.5">
        {kind.inputs.map((p) => (
          <li key={"i" + p.id} className="flex items-center gap-2">
            <span className="dot hollow" style={{ borderColor: color(p.port_type)?.color }} /> Entrée {p.label}
            <span className="text-muted-foreground">· {color(p.port_type)?.label}</span>
          </li>
        ))}
        {kind.outputs.map((p) => (
          <li key={"o" + p.id} className="flex items-center gap-2">
            <span className="dot" style={{ background: color(p.port_type)?.color }} /> Sortie {p.label}
            <span className="text-muted-foreground">· {color(p.port_type)?.label}</span>
          </li>
        ))}
      </ul>

      {kind.config.length > 0 && <Heading>Réglages</Heading>}
      {kind.config.map((f) => {
        if (kind.id === "schedule" && !scheduleShows(String(card.config.frequence ?? "jour"), f.key)) return null;
        const value = card.config[f.key] ?? f.default;
        const path = f.key === "input_path";
        const dynamic = ["duration", "notice"].includes(f.key);
        const typed = f.kind.type === "select" || f.kind.type === "number";
        const bound = typeof value === "string" && value.startsWith("{{");
        const id = `cfg-${card.id}-${f.key}`;
        return (
          <UiField key={f.key} className="gap-1.5">
            <FieldLabel htmlFor={id}>{f.label}</FieldLabel>
            {path ? (
              <Input id={id} placeholder="Entrée complète" value={String(value)} onChange={(e) => patch(f.key, e.target.value)} />
            ) : dynamic && typed && bound ? (
              <Input id={id} value={String(value)} onChange={(e) => patch(f.key, e.target.value || f.default)} />
            ) : (
              <ConfigInput field={f} value={value} onChange={(v) => patch(f.key, v)} />
            )}
            {(path || dynamic) && (
              <InsertData
                label={path ? "Choisir les données" : "Insérer une donnée"}
                items={paths}
                onReset={() => patch(f.key, f.default)}
                onPick={(key) => {
                  const prefix = typed || value === f.default ? "" : String(value);
                  patch(f.key, path ? key : prefix + "{{" + key + "}}");
                }}
              />
            )}
            {f.key === "mapping" && (
              <InsertData
                label="Ajouter un champ reçu"
                items={paths.filter(([key]) => key.startsWith("input.")).map(([key]) => [key.slice(6), key.slice(6)])}
                onPick={(key) => patch(f.key, [value, key.split(".").at(-1) + " = " + key].filter(Boolean).join("\n"))}
              />
            )}
            {path && (
              <FieldDescription className="text-xs">
                input désigne l’entrée de la carte, event la demande initiale. Exécutez le flux pour découvrir les champs.
              </FieldDescription>
            )}
          </UiField>
        );
      })}
      {kind.id === "webhook" && <HookAddress projectId={projectId} cardId={card.id} onError={onError} />}
      {kind.id === "source_event" && (
        <>
          <Heading>Réception serveur à serveur</Heading>
          {!palette?.inbound && <Note warn>Réception désactivée sur cette instance. Test manuel uniquement.</Note>}
          <pre className="sample">{location.origin + "/api/inbound/" + projectId + "/" + encodeURIComponent(card.id)}</pre>
          <Note>POST JSON ou formulaire encodé. Le serveur source doit fournir le jeton Bearer de l’instance. Ne le placez jamais dans une page publique.</Note>
          {location.protocol !== "https:" && <Note warn>Utilisez HTTPS avant toute transmission hors de la machine locale.</Note>}
        </>
      )}
      {kind.family === "trigger" && (
        <>
          <Heading>Données d'essai (JSON)</Heading>
          <Textarea
            className="font-mono text-xs"
            rows={5}
            spellCheck={false}
            aria-label="Données d'essai"
            value={typeof card.config.payload === "string" ? card.config.payload : "{}"}
            onChange={(e) => cd.patchCard(card.id, { config: { ...card.config, payload: e.target.value } })}
          />
          <Button onClick={() => onRun(card.id)}>
            <PlayIcon /> Exécuter depuis ce déclencheur
          </Button>
        </>
      )}

      {kind.id === "bounds" && (
        <>
          <Heading>Paliers et confiance</Heading>
          {bounds ? (
            <>
              <p className="text-xs">
                Palier actuel : <strong>{bounds.tiers[bounds.state.tier] ?? "?"}</strong> · confiance {bounds.state.confidence} · incidents{" "}
                {bounds.state.incidents}
              </p>
              <ol className="grid max-h-60 list-decimal gap-1 overflow-auto pl-5 text-xs">
                {[...bounds.state.history].reverse().map((h, i) => (
                  <li
                    key={i}
                    className={
                      h.kind === "incident" || h.kind === "demoted" ? "text-destructive" : h.kind === "promoted" ? "text-emerald-600 dark:text-emerald-400" : ""
                    }
                  >
                    <strong>{EVENT_LABEL[h.kind] ?? h.kind}</strong> <span className="text-muted-foreground">({bounds.tiers[h.tier] ?? h.tier})</span> {h.note}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <Note>Pas encore d'historique : la première séquence commence au premier palier.</Note>
          )}
          <Button variant="outline" onClick={() => api.resetBounds(projectId, card.id).catch(onError)}>
            <RotateCcwIcon /> Remettre au premier palier
          </Button>
        </>
      )}

      <Heading>Dernière exécution</Heading>
      {live ? (
        <div className={`grid gap-2 rounded-lg border p-3 ${RUN_TONE[live.status] ?? ""}`}>
          <div className="flex items-center gap-2">
            <Badge variant={live.status === "error" || live.status === "incident" ? "destructive" : "secondary"}>
              {STATUS_LABEL[live.status] ?? live.status}
            </Badge>
            <span className="text-xs text-muted-foreground">{new Date(live.at).toLocaleTimeString("fr-FR")}</span>
          </div>
          <div className="text-xs">{live.message}</div>
          {live.sample !== undefined && live.sample !== null && <pre className="sample">{JSON.stringify(live.sample, null, 2)}</pre>}
          {(live.status === "error" || live.status === "incident") && run && (
            <Button variant="outline" size="sm" onClick={() => onRun(run.trigger)}>
              <RotateCcwIcon /> Rejouer l'exécution
            </Button>
          )}
        </div>
      ) : (
        <Note>Pas encore exécutée. Sélectionnez un déclencheur puis « Exécuter ».</Note>
      )}

      <Separator className="my-2" />
      <Button variant="destructive" onClick={() => cd.removeCard(card.id)}>
        <Trash2Icon /> Supprimer la carte
      </Button>
    </Panel>
  );
}

export function ZoneInspector({
  cd,
  zone,
  activity,
  catalog,
  onRun,
  onStop,
}: {
  cd: CanvasDoc;
  zone: Zone;
  activity: ZoneActivity;
  catalog: Catalog;
  onRun: (id: string) => void;
  onStop: (zoneId: string) => void;
}) {
  const { members, state, last, running } = activity;
  const count = members.length;
  const patch = (change: Partial<Zone>) => cd.patchZone(zone.id, change);
  // Zone d'objectif (Condition « input.… < N ») : le compteur change N dans la règle et les libellés.
  const quota = zoneQuota(zone, members);
  const setQuota = (value: number) => {
    if (!quota) return;
    const change = quotaPatch(zone, quota, value, members);
    cd.transact(() => {
      cd.patchCard(quota.card.id, change.card);
      for (const o of change.others) cd.patchCard(o.id, o.change);
      patch(change.zone);
    });
  };
  const kind = (c: CardInstance) => catalog.cards.find((k) => k.id === c.kind);
  const triggers = [...cd.cards.values()].filter((c) => kind(c)?.family === "trigger");
  const starts = triggers.filter((c) => c.zoneId === zone.id);
  const wired = new Set([...cd.wires.values()].map((w) => w.target));
  const entries = members.filter((c) => !wired.has(c.id) && kind(c)?.inputs.some((p) => p.port_type === "event"));
  return (
    <Panel>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Zone</span>
        <Badge variant={zone.paused ? "outline" : "secondary"}>{zone.paused ? "En pause" : state}</Badge>
      </div>
      <Input
        aria-label="Nom de la zone"
        className="h-9 text-base font-semibold"
        value={zone.label}
        onChange={(e) => patch({ label: e.target.value })}
      />
      <p className="text-xs text-muted-foreground">
        {count} carte{count > 1 ? "s" : ""}
      </p>
      {quota && (
        <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <div className="grid gap-0.5">
            <span className="font-medium">Quota de l'objectif</span>
            <span className="text-xs text-muted-foreground">Le bot agit tant qu'il en a moins.</span>
          </div>
          <div className="flex items-center gap-1">
            <Button size="icon" variant="outline" className="size-7" aria-label="Diminuer le quota" disabled={quota.value <= (quota.path === "input.home.width" ? 3 : 1)} onClick={() => setQuota(quota.value - 1)}>
              −
            </Button>
            <span className="min-w-8 text-center font-semibold tabular-nums">{quota.value}</span>
            <Button size="icon" variant="outline" className="size-7" aria-label="Augmenter le quota" onClick={() => setQuota(quota.value + 1)}>
              +
            </Button>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
        <div className="grid gap-0.5">
          <span className="font-medium">Zone active</span>
          <span className="text-xs text-muted-foreground">La pause exclut cette zone des prochains flux. Les exécutions déjà lancées continuent.</span>
        </div>
        <Switch checked={!zone.paused} onCheckedChange={(on) => patch({ paused: !on })} aria-label="Zone active" />
      </div>
      {running > 0 && (
        <Button variant="destructive" onClick={() => onStop(zone.id)}>
          <SquareIcon /> Arrêter les flux entiers concernés ({running})
        </Button>
      )}
      {last && (
        <p className="sample">
          {new Date(last.at).toLocaleTimeString("fr-FR")} · {last.message}
        </p>
      )}
      {starts.length > 0 && <Heading>Déclencher un flux</Heading>}
      {starts.map((c) => (
        <Button key={c.id} disabled={zone.paused} onClick={() => onRun(c.id)}>
          <PlayIcon /> {c.label}
        </Button>
      ))}
      <Heading>Écoute d’un autre déclencheur du projet</Heading>
      <UiField className="gap-1.5">
        <FieldLabel>Source de l’événement</FieldLabel>
        <Choice
          label="Source de l’événement"
          value={zone.listenTo ?? ""}
          onChange={(v) => patch({ listenTo: v, entryCard: "" })}
          none="Fils manuels uniquement"
          options={triggers.map((c) => ({ value: c.id, label: c.label }))}
        />
      </UiField>
      {zone.listenTo && (
        <>
          <UiField className="gap-1.5">
            <FieldLabel>Carte de réception</FieldLabel>
            <Choice
              label="Carte de réception"
              value={zone.entryCard ?? ""}
              onChange={(v) => patch({ entryCard: v })}
              placeholder="Choisir une entrée libre…"
              options={entries.map((c) => ({ value: c.id, label: c.label }))}
            />
          </UiField>
          {!entries.length && (
            <Note>Placez dans cette zone une carte avec une entrée Événement libre, par exemple une sélection de champs.</Note>
          )}
          <UiField className="gap-1.5">
            <FieldLabel htmlFor={`rule-${zone.id}`}>Filtre sur la demande initiale</FieldLabel>
            <Input id={`rule-${zone.id}`} value={zone.eventRule ?? ""} placeholder="input.total >= 50" onChange={(e) => patch({ eventRule: e.target.value })} />
            <FieldDescription className="text-xs">
              Sans filtre, chaque événement de la source active cette entrée. Le lien en pointillé représente l’abonnement.
            </FieldDescription>
          </UiField>
        </>
      )}
      <Heading>Couleur</Heading>
      <div className="flex gap-2">
        {ZONE_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className={`size-7 rounded-md border transition ${zone.color === c ? "ring-2 ring-foreground ring-offset-2 ring-offset-background" : ""}`}
            style={{ background: c }}
            onClick={() => cd.patchZone(zone.id, { color: c })}
            aria-label={`Couleur ${c}`}
          />
        ))}
      </div>
      <Separator className="my-2" />
      <Button variant="destructive" onClick={() => cd.removeZone(zone.id)}>
        <Trash2Icon /> Supprimer la zone (garde les cartes)
      </Button>
    </Panel>
  );
}
