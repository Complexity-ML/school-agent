import { useEffect, useMemo, useState } from "react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderInputIcon,
  FolderKanbanIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { toast } from "sonner";
import { api, type Dashboard, type Project, type Team, type User } from "@/api";
import { AppShell } from "@/components/app-shell";
import { RunStatusBadge, ToneBadge } from "@/components/status-badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ROLE_LABEL, ago } from "@/lib/format";

const PERSONAL = "personal";
const manages = (r: Project["role"] | Team["role"]) => r === "owner" || r === "admin";

type Data = { teams: Team[]; projects: Project[]; archived: Project[]; board: Dashboard };

export function ProjectsPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [space, setSpace] = useState(PERSONAL);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);

  const load = async () => {
    try {
      const [teams, projects, archived, board] = await Promise.all([api.teams(), api.projects(), api.archived(), api.dashboard()]);
      setData({ teams, projects, archived, board });
      setSpace((s) => (s === PERSONAL || teams.some((t) => t.id === s) ? s : PERSONAL));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    void load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, []);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) toast.success(done);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const team = data?.teams.find((t) => t.id === space);
  const inSpace = (p: Project) => p.visibility !== "demo" && p.teamId === (team?.id ?? null);
  const projects = useMemo(() => data?.projects.filter(inSpace) ?? [], [data, space]); // eslint-disable-line react-hooks/exhaustive-deps
  const archived = data?.archived.filter(inSpace) ?? [];
  const state = useMemo(() => new Map(data?.board.projects.map((s) => [s.id, s]) ?? []), [data]);
  const canCreate = !team || team.role !== "reader";
  const open = (p: Project) => (location.hash = `#/p/${p.id}`);
  const destinations = data?.teams.filter((t) => t.id !== space && manages(t.role)) ?? [];

  const mine = data?.board.projects ?? [];
  const recent = data?.board.recentRuns ?? [];
  const running = mine.reduce((n, s) => n + s.running, 0);
  const pending = mine.reduce((n, s) => n + s.pendingProposals, 0);
  const failing = mine.filter((s) => s.lastRun && ["error", "incident"].includes(s.lastRun.status)).length;

  return (
    <AppShell
      user={user}
      section="projects"
      title="Mes projets"
      onLogout={onLogout}
      actions={
        canCreate && (
          <Button onClick={() => setCreating(true)}>
            <PlusIcon /> Nouveau projet
          </Button>
        )
      }
    >
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Impossible de charger vos projets</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Projets" value={data ? data.projects.filter((p) => p.visibility !== "demo").length : null} hint="dans tous vos espaces" />
        <Stat label="Exécutions en cours" value={data ? running : null} hint="sur l'ensemble des projets" />
        <Stat label="Propositions à valider" value={data ? pending : null} hint="envoyées par Claude ou ChatGPT" tone={pending ? "warn" : undefined} />
        <Stat label="Projets en erreur" value={data ? failing : null} hint="dernière exécution en échec" tone={failing ? "error" : undefined} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{team ? `Projets de l'équipe ${team.name}` : "Mes projets privés"}</CardTitle>
          <CardDescription>
            {team ? `Votre rôle dans cette équipe : ${ROLE_LABEL[team.role]}.` : "Visibles par vous seul. Partagez-les en les déplaçant dans une équipe."}
          </CardDescription>
          {data && data.teams.length > 0 && (
            <CardAction>
              <Tabs value={space} onValueChange={setSpace}>
                <TabsList>
                  <TabsTrigger value={PERSONAL}>Privés</TabsTrigger>
                  {data.teams.map((t) => (
                    <TabsTrigger key={t.id} value={t.id}>
                      {t.name}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          {!data ? (
            <div className="grid gap-2">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : projects.length === 0 ? (
            <Empty className="border border-dashed">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <FolderKanbanIcon />
                </EmptyMedia>
                <EmptyTitle>{team ? "Aucun projet dans cette équipe" : "Vous n'avez pas encore de projet"}</EmptyTitle>
                <EmptyDescription>
                  Un projet est un canevas où vous reliez vos services cloud, vos workflows et vos agents. Créez-en un pour commencer.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent className="flex-row justify-center gap-2">
                {canCreate && (
                  <Button onClick={() => setCreating(true)}>
                    <PlusIcon /> Créer un projet
                  </Button>
                )}
              </EmptyContent>
            </Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nom</TableHead>
                  <TableHead className="hidden md:table-cell">Rôle</TableHead>
                  <TableHead className="hidden sm:table-cell">Dernière modification</TableHead>
                  <TableHead>État</TableHead>
                  <TableHead className="w-12">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {projects.map((p) => {
                  const s = state.get(p.id);
                  return (
                    <TableRow key={p.id} className="cursor-pointer" onClick={() => open(p)}>
                      <TableCell className="font-medium">
                        <a href={`#/p/${p.id}`} className="hover:underline" onClick={(e) => e.stopPropagation()}>
                          {p.name}
                        </a>
                        {p.betaBounded && (
                          <Badge variant="secondary" className="ml-2">
                            Automatisation bornée
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground md:table-cell">{ROLE_LABEL[p.role]}</TableCell>
                      <TableCell className="hidden text-muted-foreground sm:table-cell">{ago(s?.editedAt ?? p.createdAt)}</TableCell>
                      <TableCell>
                        <ProjectState running={s?.running ?? 0} pending={s?.pendingProposals ?? 0} last={s?.lastRun?.status} />
                      </TableCell>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon-sm" aria-label={`Actions pour ${p.name}`}>
                              <MoreHorizontalIcon />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-52">
                            <DropdownMenuItem onSelect={() => open(p)}>
                              <ExternalLinkIcon /> Ouvrir
                            </DropdownMenuItem>
                            {p.role !== "reader" && (
                              <DropdownMenuItem onSelect={() => setRenaming(p)}>
                                <PencilIcon /> Renommer
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem onSelect={() => act(async () => open(await api.copy(p.id)))}>
                              <CopyIcon /> Faire une copie privée
                            </DropdownMenuItem>
                            {manages(p.role) && (team || destinations.length > 0) && (
                              <DropdownMenuSub>
                                <DropdownMenuSubTrigger>
                                  <FolderInputIcon /> Déplacer vers
                                </DropdownMenuSubTrigger>
                                <DropdownMenuSubContent>
                                  {team && (
                                    <DropdownMenuItem onSelect={() => act(() => api.patchProject(p.id, { destination: PERSONAL }), "Projet déplacé dans vos projets privés.")}>
                                      Mes projets privés
                                    </DropdownMenuItem>
                                  )}
                                  {destinations.map((t) => (
                                    <DropdownMenuItem key={t.id} onSelect={() => act(() => api.patchProject(p.id, { destination: t.id }), `Projet déplacé dans l'équipe ${t.name}.`)}>
                                      Équipe {t.name}
                                    </DropdownMenuItem>
                                  ))}
                                </DropdownMenuSubContent>
                              </DropdownMenuSub>
                            )}
                            {manages(p.role) && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => act(() => api.archive(p.id), "Projet archivé.")}>
                                  <ArchiveIcon /> Archiver
                                </DropdownMenuItem>
                                <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(p)}>
                                  <Trash2Icon /> Supprimer
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          {archived.length > 0 && (
            <Collapsible className="mt-4">
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm">
                  <ArchiveIcon /> Projets archivés ({archived.length})
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <Table>
                  <TableBody>
                    {archived.map((p) => (
                      <TableRow key={p.id}>
                        <TableCell className="text-muted-foreground">{p.name}</TableCell>
                        <TableCell className="w-32 text-right">
                          <Button variant="outline" size="sm" onClick={() => act(() => api.restore(p.id), "Projet restauré.")}>
                            <ArchiveRestoreIcon /> Restaurer
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CollapsibleContent>
            </Collapsible>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader>
            <CardTitle>Exécutions récentes</CardTitle>
            <CardDescription>Les dernières exécutions de tous vos projets.</CardDescription>
          </CardHeader>
          <CardContent>
            {!data ? (
              <Skeleton className="h-24 w-full" />
            ) : recent.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Aucune exécution pour l'instant. Ouvrez un projet et cliquez sur « Exécuter » dans la barre du haut.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Projet</TableHead>
                    <TableHead>Statut</TableHead>
                    <TableHead className="hidden xl:table-cell">Détail</TableHead>
                    <TableHead className="text-right">Début</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recent.map((r) => (
                    <TableRow key={r.id} className="cursor-pointer" onClick={() => (location.hash = `#/p/${r.projectId}`)}>
                      <TableCell className="font-medium">{r.projectName}</TableCell>
                      <TableCell>
                        <RunStatusBadge status={r.status} />
                      </TableCell>
                      <TableCell className="hidden max-w-56 truncate text-muted-foreground xl:table-cell" title={r.message ?? ""}>
                        {r.message ?? "—"}
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap text-muted-foreground">{ago(r.startedAt)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

      </div>

      <CreateDialog
        open={creating}
        onOpenChange={setCreating}
        teams={data?.teams.filter((t) => t.role !== "reader") ?? []}
        space={space}
        onCreate={(name, teamId) => act(async () => open(await api.createProject(name, teamId)))}
      />
      <RenameDialog project={renaming} onClose={() => setRenaming(null)} onRename={(p, name) => act(() => api.patchProject(p.id, { name }), "Projet renommé.")} />
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Supprimer « {deleting?.name} » ?</AlertDialogTitle>
            <AlertDialogDescription>
              Le canevas, ses exécutions et ses données sont supprimés définitivement. Pour simplement le ranger, archivez-le plutôt.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annuler</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => deleting && act(() => api.remove(deleting.id), "Projet supprimé.")}>
              Supprimer définitivement
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: number | null; hint: string; tone?: "warn" | "error" }) {
  return (
    <Card className="gap-1 py-4">
      <CardHeader className="px-4">
        <CardDescription>{label}</CardDescription>
        <CardTitle className={tone === "error" ? "text-2xl text-destructive" : tone === "warn" ? "text-2xl text-amber-600 dark:text-amber-400" : "text-2xl"}>
          {value === null ? <Skeleton className="h-7 w-10" /> : value}
        </CardTitle>
      </CardHeader>
      <CardContent className="px-4 text-xs text-muted-foreground">{hint}</CardContent>
    </Card>
  );
}

function ProjectState({ running, pending, last }: { running: number; pending: number; last?: string }) {
  if (pending > 0) return <ToneBadge tone="warn">{pending} proposition{pending > 1 ? "s" : ""} à valider</ToneBadge>;
  if (running > 0) return <ToneBadge tone="busy">{running} en cours</ToneBadge>;
  if (!last) return <span className="text-sm text-muted-foreground">Jamais exécuté</span>;
  return <RunStatusBadge status={last} />;
}

function CreateDialog({
  open,
  onOpenChange,
  teams,
  space,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  teams: Team[];
  space: string;
  onCreate: (name: string, teamId?: string) => void;
}) {
  const [name, setName] = useState("");
  const [where, setWhere] = useState(space);
  useEffect(() => {
    if (open) {
      setName("");
      setWhere(teams.some((t) => t.id === space) ? space : PERSONAL);
    }
  }, [open, space, teams]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            onOpenChange(false);
            onCreate(name.trim(), where === PERSONAL ? undefined : where);
          }}
        >
          <DialogHeader>
            <DialogTitle>Nouveau projet</DialogTitle>
            <DialogDescription>Le canevas s'ouvre vide : ajoutez ensuite vos zones et vos blocs depuis la palette.</DialogDescription>
          </DialogHeader>
          <FieldGroup className="py-4">
            <Field>
              <FieldLabel htmlFor="new-name">Nom du projet</FieldLabel>
              <Input id="new-name" autoFocus required maxLength={120} placeholder="Ex. Tri des tickets de support" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            {teams.length > 0 && (
              <Field>
                <FieldLabel>Espace</FieldLabel>
                <Select value={where} onValueChange={setWhere}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={PERSONAL}>Mes projets privés</SelectItem>
                    {teams.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        Équipe {t.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Annuler
            </Button>
            <Button type="submit" disabled={!name.trim()}>
              Créer et ouvrir
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RenameDialog({ project, onClose, onRename }: { project: Project | null; onClose: () => void; onRename: (p: Project, name: string) => void }) {
  const [name, setName] = useState("");
  useEffect(() => setName(project?.name ?? ""), [project]);
  return (
    <Dialog open={!!project} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (project && name.trim()) onRename(project, name.trim());
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Renommer le projet</DialogTitle>
          </DialogHeader>
          <Field className="py-4">
            <FieldLabel htmlFor="rename">Nom</FieldLabel>
            <Input id="rename" autoFocus required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" disabled={!name.trim()}>
              Renommer
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
