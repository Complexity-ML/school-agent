import { useEffect, useState } from "react";
import { MoreHorizontalIcon, ShieldIcon, ShieldOffIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { api, type AdminUser, type User } from "@/api";
import { AppShell } from "@/components/app-shell";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { locale, t } from "@/i18n";

export function AdminPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [deleting, setDeleting] = useState<AdminUser | null>(null);
  const load = () => api.adminUsers().then(setUsers).catch((e) => toast.error(String(e)));
  useEffect(() => {
    void load();
  }, []);
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast.success(done);
      await load();
    } catch (e) {
      toast.error(t(e instanceof Error ? e.message : String(e)));
    }
  };
  return (
    <AppShell user={user} section="admin" title={t("Administration")} onLogout={onLogout}>
      <Card>
        <CardHeader>
          <CardTitle>{t("Comptes de l'instance")}</CardTitle>
          <CardDescription>{t("Tous les comptes School Agent de cette instance, avec leurs moyens de connexion.")}</CardDescription>
        </CardHeader>
        <CardContent>
          {!users ? (
            <Skeleton className="h-32 w-full" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("Email")}</TableHead>
                  <TableHead className="hidden md:table-cell">{t("Connexion")}</TableHead>
                  <TableHead className="hidden sm:table-cell">{t("Projets")}</TableHead>
                  <TableHead className="hidden lg:table-cell">{t("Inscription")}</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((u) => (
                  <TableRow key={u.id}>
                    <TableCell className="font-medium">
                      {u.email}
                      {u.isAdmin && (
                        <Badge variant="secondary" className="ml-2">{t("Admin")}</Badge>
                      )}
                      {u.id === user.id && <span className="ml-2 text-xs text-muted-foreground">{t("(vous)")}</span>}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">
                      {[u.password && t("Mot de passe"), u.google && "Google", u.github && "GitHub"].filter(Boolean).join(", ") || t("Aucune")}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{u.projects}</TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell">{new Date(u.createdAt).toLocaleDateString(locale)}</TableCell>
                    <TableCell>
                      {u.id !== user.id && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon-sm" aria-label={t("Actions pour {0}", u.email)}>
                              <MoreHorizontalIcon />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => act(() => api.adminPatchUser(u.id, { isAdmin: !u.isAdmin }), u.isAdmin ? t("Droits admin retirés.") : t("Compte promu admin."))}>
                              {u.isAdmin ? <ShieldOffIcon /> : <ShieldIcon />}
                              {u.isAdmin ? t("Retirer les droits admin") : t("Rendre admin")}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(u)}>
                              <Trash2Icon />{t(" Supprimer le compte")}</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Supprimer le compte ")}{deleting?.email} ?</AlertDialogTitle>
            <AlertDialogDescription>{t("Ses projets privés deviendront inaccessibles et ses imports d'environnements seront supprimés.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Annuler")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => deleting && act(() => api.adminDeleteUser(deleting.id), t("Compte supprimé."))}>{t("Supprimer")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}
