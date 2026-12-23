import { useEffect, useState } from "react";
import { CopyIcon, PlugIcon, RefreshCwIcon, SparklesIcon, UnplugIcon } from "lucide-react";
import { toast } from "sonner";
import { api, type User, type Grant } from "@/api";
import { AppShell } from "@/components/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { locale, t } from "@/i18n";

const date = (value:string) => new Date(value).toLocaleString(locale,{dateStyle:"medium",timeStyle:"short"});

export function ConnectorsPage({user,onLogout}:{user:User;onLogout:()=>void}) {
  const [data,setData] = useState<Awaited<ReturnType<typeof api.connectors>>>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [pending,setPending] = useState<{grant:Grant; revoke:boolean}>();
  const claude = data?.grants.some(g=>/claude/i.test(g.name));
  async function load() {
    try { setData(await api.connectors()); setError(""); }
    catch (e) { setError(String(e)); }
  }
  useEffect(()=>{
    void load();
    const refresh=()=>void load();
    window.addEventListener("focus",refresh);
    return ()=>window.removeEventListener("focus",refresh);
  },[]);
  async function change(grant:Grant,revoke:boolean) {
    setBusy(true);
    try {
      if(revoke) await api.revokeGrant(grant.id);
      else await api.editGrant(grant.id,!grant.canEdit);
      setPending(undefined);
      toast.success(revoke?t("Accès révoqué"):grant.canEdit?t("Édition désactivée"):t("Édition autorisée"));
      await load();
    } catch(e) { toast.error(String(e)); }
    finally { setBusy(false); }
  }
  return <AppShell user={user} onLogout={onLogout} title={t("Connecteurs")} section="connectors"
    actions={<Button variant="outline" size="sm" onClick={()=>void load()}><RefreshCwIcon/>{t(" Actualiser")}</Button>}>
    <div className="flex w-full max-w-4xl flex-col gap-6">
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              <span className="grid size-7 place-items-center rounded-md bg-[#D97757] text-white"><SparklesIcon className="size-4"/></span>
              Claude
              <Badge variant="secondary">{t("Recommandé")}</Badge>
              {claude && <Badge variant="outline" className="border-emerald-300 text-emerald-700 dark:border-emerald-800 dark:text-emerald-300">{t("Connecté")}</Badge>}
            </CardTitle>
            <CardDescription>{t("Claude pilote School Agent avec votre compte : il lit vos projets, modifie les canevas et propose des exécutions selon les droits ci-dessous. Aucune clé API : c’est votre abonnement Claude qui sert.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <ol className="grid list-decimal gap-2 pl-5 text-sm">
              <li>{t("Dans Claude (web, bureau ou mobile), ouvrez ")}<strong>{t("Paramètres → Connecteurs")}</strong>{t(", puis ")}<strong>{t("Ajouter un connecteur personnalisé")}</strong>.</li>
              <li>{t("Nommez-le « School Agent » et collez l’adresse ci-dessous.")}</li>
              <li>{t("Cliquez sur ")}<strong>{t("Se connecter")}</strong>{t(", identifiez-vous avec votre compte School Agent et autorisez l’accès.")}</li>
              <li>{t("Revenez ici pour choisir ce que Claude a le droit de faire.")}</li>
            </ol>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><PlugIcon className="size-4"/>{t("ChatGPT, Codex et autres")}</CardTitle>
            <CardDescription>{t("Tout assistant qui accepte un serveur MCP distant avec connexion OAuth : ajoutez la même adresse dans ses réglages de connecteurs, puis autorisez l’accès avec votre compte School Agent.")}</CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">{t("Chaque assistant autorisé apparaît ci-dessous avec ses propres droits. Vous pouvez le révoquer à tout moment.")}</CardContent>
        </Card>
      </div>
      <Card size="sm">
        <CardHeader>
          <CardTitle>{t("Adresse du connecteur School Agent")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <code className="grow break-all rounded-md bg-muted px-3 py-2 text-sm">{data?.url ?? "…"}</code>
          <Button disabled={!data} onClick={async()=>{
            if(data) try{await navigator.clipboard.writeText(data.url);toast.success(t("Adresse copiée"));}
            catch{toast.error(t("Sélectionnez l’adresse pour la copier."));}
          }}><CopyIcon/>{t(" Copier l’adresse")}</Button>
        </CardContent>
      </Card>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div>
        <h2 className="text-lg font-semibold">{t("Assistants autorisés ")}{data && <Badge variant="secondary">{data.grants.length}</Badge>}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("Ces assistants peuvent consulter vos projets et services. Selon vos droits, ils peuvent aussi proposer une exécution ou arrêter un flux. Chaque lancement reste soumis à validation.")}</p>
      </div>
      {!data && !error && <Skeleton className="h-36 w-full"/>}
      {data?.grants.length===0 && <Empty className="border border-dashed"><EmptyHeader>
        <EmptyTitle>{t("Aucun assistant autorisé")}</EmptyTitle>
        <EmptyDescription>{t("Suivez les étapes ci-dessus : Claude apparaîtra ici dès que vous aurez autorisé l’accès.")}</EmptyDescription>
      </EmptyHeader></Empty>}
      {data?.grants.map(g=><Card key={g.id}>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2"><PlugIcon className="size-4"/>{g.name}
            <Badge variant="secondary">{t("Autorisé")}</Badge>
          </CardTitle>
          <CardDescription>{t("Autorisé le ")}{date(g.authorizedAt)} · {g.lastUsedAt?"Dernier appel le "+date(g.lastUsedAt):t("Aucun appel enregistré")}{t(" · Expiration le ")}{date(g.expiresAt)}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
            <div>
              <label className="text-sm font-medium" htmlFor={g.id}>{t("Créer et modifier des projets")}</label>
              <p className="mt-1 text-sm text-muted-foreground">{t("Autorise la création de projets et l’édition des zones, cartes et fils dans les espaces où vous pouvez écrire.")}</p>
            </div>
            <Switch id={g.id} disabled={busy} checked={g.canEdit} onCheckedChange={on=>on?setPending({grant:g,revoke:false}):void change(g,false)}/>
          </div>
          {(["canManage","canBounds"] as const).map(key=>{
            const title=key==="canManage"?t("Gérer les équipes, projets et sources"):t("Piloter l’automatisation bornée");
            const detail=key==="canManage"?t("Inviter, modifier les rôles, déplacer ou supprimer des projets et gérer leurs sources selon vos droits."):t("Activer les bornes, configurer les contrôles avec le droit d’édition, puis examiner les lots et décider selon le mode de chaque carte.");
            return <div key={key} className="flex items-center justify-between gap-4 rounded-lg border p-4">
              <div><label className="text-sm font-medium" htmlFor={g.id+key}>{title}</label><p className="mt-1 text-sm text-muted-foreground">{detail}</p></div>
              <Switch id={g.id+key} checked={g[key]} disabled={busy} onCheckedChange={async on=>{
                if(on&&!confirm(g.name+" · "+title+" ? "+detail))return;
                setBusy(true);
                try{await api.permission(g.id,key,on);await load();}catch(e){toast.error(String(e));}finally{setBusy(false);}
              }}/>
            </div>;
          })}
          <Button variant="outline" size="sm" className="text-destructive" disabled={busy} onClick={()=>setPending({grant:g,revoke:true})}><UnplugIcon/>{t(" Révoquer l’accès")}</Button>
        </CardContent>
      </Card>)}
      <p className="text-sm text-muted-foreground">{t("Pour connecter une API ou un serveur MCP que vos canevas appellent, ouvrez ")}<a className="underline" href="#/services">{t("Services")}</a>.</p>
    </div>
    <Dialog open={!!pending} onOpenChange={open=>{if(!open)setPending(undefined);}}>
      {pending && <DialogContent>
        <DialogHeader>
          <DialogTitle>{pending.revoke?t("Révoquer l’accès de "):t("Autoriser l’édition pour ")}{pending.grant.name} ?</DialogTitle>
          <DialogDescription>{pending.revoke?t("Cette connexion sera coupée. Les projets seront conservés. Une nouvelle autorisation sera nécessaire pour se reconnecter."):t("Cet assistant pourra modifier directement vos projets privés et ceux de vos équipes selon votre rôle. Les changements seront visibles par les autres membres.")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={()=>setPending(undefined)}>{t("Annuler")}</Button>
          <Button variant={pending.revoke?"destructive":"default"} disabled={busy} onClick={()=>void change(pending.grant,pending.revoke)}>{pending.revoke?t("Révoquer"):t("Autoriser l’édition")}</Button>
        </DialogFooter>
      </DialogContent>}
    </Dialog>
  </AppShell>;
}
