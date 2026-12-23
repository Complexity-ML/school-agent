import { useEffect, useState } from "react";
import { PlusIcon, UserMinusIcon, UsersIcon } from "lucide-react";
import { toast } from "sonner";
import { api, type Invitation, type Role, type Team, type User } from "@/api";
import { AppShell } from "@/components/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROLE_LABEL } from "@/lib/format";
import { t } from "@/i18n";

const manages = (r: Role) => r === "owner" || r === "admin";

function RoleSelect({ value, onChange, label }: { value: Role; onChange: (r: Role) => void; label: string }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as Role)}>
      <SelectTrigger size="sm" className="w-32" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="reader">{t("Lecteur")}</SelectItem>
        <SelectItem value="editor">{t("Éditeur")}</SelectItem>
        <SelectItem value="admin">{t("Admin")}</SelectItem>
      </SelectContent>
    </Select>
  );
}

export function TeamsPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [invites,setInvites]=useState<Invitation[]>([]);
  const load = () => Promise.all([api.teams(),api.invitations()]).then(([t,i])=>{setTeams(t);setInvites(i);}).catch((e) => toast.error(String(e)));
  useEffect(() => {
    void load();
  }, []);
  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) toast.success(done);
      await load();
    } catch (e) {
      toast.error(t(e instanceof Error ? e.message : String(e)));
    }
  };
  return (
    <AppShell
      user={user}
      section="teams"
      title={t("Équipes")}
      onLogout={onLogout}
      actions={
        <Button onClick={() => setCreating(true)}>
          <PlusIcon />{t(" Nouvelle équipe")}</Button>
      }
    >
      <p className="max-w-2xl text-sm text-muted-foreground">{t("Une équipe partage des projets entre plusieurs comptes. Les lecteurs consultent, les éditeurs modifient les canevas, les admins gèrent les membres et les projets.")}</p>
      {invites.length>0 && <Card>
        <CardHeader><CardTitle>{t("Invitations en attente")}</CardTitle><CardDescription>{t("Dans School Agent uniquement · validité de 7 jours")}</CardDescription></CardHeader>
        <CardContent className="grid gap-3">
          {invites.map(i=><div key={i.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="grow">{i.teamName} · {ROLE_LABEL[i.role]} · {i.incoming?"De "+i.sender:"Pour "+i.email}</span>
            {i.incoming && <Button size="sm" onClick={()=>act(()=>api.respond(i.id,"accept"))}>{t("Accepter")}</Button>}
            <Button size="sm" variant="outline" onClick={()=>act(()=>api.respond(i.id,i.incoming?"decline":"cancel"))}>{i.incoming?t("Refuser"):t("Annuler")}</Button>
          </div>)}
        </CardContent>
      </Card>}
      {!teams ? (
        <Skeleton className="h-40 w-full" />
      ) : teams.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UsersIcon />
            </EmptyMedia>
            <EmptyTitle>{t("Aucune équipe")}</EmptyTitle>
            <EmptyDescription>{t("Créez une équipe pour partager des projets avec d'autres comptes de cette instance.")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setCreating(true)}>
              <PlusIcon />{t(" Créer une équipe")}</Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          {teams.map((team) => (
            <Card key={team.id}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  {team.name} <Badge variant="secondary">{ROLE_LABEL[team.role]}</Badge>
                </CardTitle>
                <CardDescription>
                  {team.members.length}{t(" membre")}{team.members.length > 1 ? "s" : ""}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("Membre")}</TableHead>
                      <TableHead>{t("Rôle")}</TableHead>
                      <TableHead className="w-10" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {team.members.map((m) => {
                      const editable = manages(team.role) && m.role !== "owner" && m.email !== user.email;
                      return (
                        <TableRow key={m.email}>
                          <TableCell className="max-w-48 truncate">{m.email}</TableCell>
                          <TableCell>
                            {editable ? (
                              <RoleSelect value={m.role} label={t("Rôle de {0}", m.email)} onChange={(r) => act(() => api.member(team.id, m.email, r), t("Rôle mis à jour."))} />
                            ) : (
                              <span className="text-muted-foreground">{ROLE_LABEL[m.role]}</span>
                            )}
                          </TableCell>
                          <TableCell>
                            {editable && (
                              <Button variant="ghost" size="icon-sm" aria-label={t("Retirer {0}", m.email)} onClick={() => act(() => api.member(team.id, m.email, null), t("Membre retiré."))}>
                                <UserMinusIcon />
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
              {manages(team.role) && (
                <CardFooter>
                  <AddMember onAdd={(email, role) => act(() => api.invite(team.id, email, role), t("Invitation envoyée dans School Agent."))} />
                </CardFooter>
              )}
            </Card>
          ))}
        </div>
      )}
      <CreateTeam open={creating} onOpenChange={setCreating} onCreate={(name) => act(() => api.createTeam(name), t("Équipe créée."))} />
    </AppShell>
  );
}

function AddMember({ onAdd }: { onAdd: (email: string, role: Role) => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("editor");
  return (
    <form
      className="flex w-full flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onAdd(email.trim(), role);
        setEmail("");
      }}
    >
      <Input type="email" required placeholder={t("Email d'un compte existant")} className="min-w-48 flex-1" value={email} onChange={(e) => setEmail(e.target.value)} />
      <RoleSelect value={role} onChange={setRole} label={t("Rôle du nouveau membre")} />
      <Button type="submit" variant="outline">{t("Inviter")}</Button>
    </form>
  );
}

function CreateTeam({ open, onOpenChange, onCreate }: { open: boolean; onOpenChange: (o: boolean) => void; onCreate: (name: string) => void }) {
  const [name, setName] = useState("");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onCreate(name.trim());
            setName("");
            onOpenChange(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("Nouvelle équipe")}</DialogTitle>
            <DialogDescription>{t("Vous en serez le propriétaire. Ajoutez ensuite les membres par leur email.")}</DialogDescription>
          </DialogHeader>
          <Field className="py-4">
            <FieldLabel htmlFor="team-name">{t("Nom de l'équipe")}</FieldLabel>
            <Input id="team-name" autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("Annuler")}</Button>
            <Button type="submit" disabled={!name.trim()}>{t("Créer")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
