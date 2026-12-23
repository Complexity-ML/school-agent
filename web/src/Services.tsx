import { useEffect, useState } from "react";
import { Icon, operationIcon } from "./icons";
import { Logo } from "./logos";
import { ArrowLeftIcon, PlusIcon, UploadIcon, FileSpreadsheetIcon, BracesIcon, PlugIcon, RefreshCwIcon, KeyRoundIcon } from "lucide-react";
import { toast } from "sonner";
import { api, type Project, type User } from "./api";
import { AppShell } from "@/components/app-shell";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { locale, t } from "@/i18n";

type Source = {
  id:string; name:string; kind:string; owned:boolean; managed:boolean; total:number; url:string|null; hasKey:boolean; auth?:{mode:string;name:string}|null;
  syncedAt:string|null; revision:number; error:string|null; projects:string[];
};
type Item = { id:string; name:string; kind:string; description?:string; state?:string; fields?:string[]; related?:string[]; access?:string };
const names = new Map(Object.entries({postgres:"PostgreSQL",mysql:"MySQL / MariaDB",smtp:t("Envoi d’emails"),app:t("Application connectée"),s3:t("Stockage de fichiers"),resource:t("Données"),action:t("Opération"),event:t("Événement"),prompt:t("Consigne"),openapi:"API",mcp:t("Serveur MCP"),manifest:t("Description"),push:t("Connecteur local")}));
const label = (key:string)=>names.get(key) ?? key;
function localFields(fileName:string,text:string){
  let fields:string[];
  if(fileName.toLowerCase().endsWith(".csv")){
    const header=text.split(/\r?\n/,1)[0].replace(/^\uFEFF/,"");
    const separator=[",",";","\t"].sort((a,b)=>header.split(b).length-header.split(a).length)[0];
    fields=[]; let value="",quoted=false;
    for(let i=0;i<header.length;i++){
      const c=header[i];
      if(c==='"' && quoted && header[i+1]==='"'){value+='"';i++;}
      else if(c==='"')quoted=!quoted;
      else if(c===separator&&!quoted){fields.push(value.trim());value="";}
      else value+=c;
    }
    if(quoted)throw Error(t("En-tête CSV incomplet"));
    fields.push(value.trim());
  }else{
    const parsed=JSON.parse(text);
    const rows=Array.isArray(parsed)?parsed:[parsed];
    if(rows.some(r=>!r||typeof r!=="object"||Array.isArray(r)))throw Error(t("Objet JSON ou liste d’objets attendue"));
    fields=[...new Set(rows.flatMap(r=>Object.keys(r)))];
  }
  if(!fields.length||fields.some(k=>!k))throw Error(t("Aucun champ exploitable"));
  return JSON.stringify({capabilities:[{id:fileName,kind:"resource",name:fileName.replace(/\.[^.]+$/,""),fields}]},null,2);
}
async function request<T>(path="",method="GET",body?:unknown):Promise<T>{
  const res=await fetch("/api/"+path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  if(!res.ok) throw Error((await res.json().catch(()=>({}))).error ?? t("Opération impossible ({0})", res.status));
  return res.status===204 ? undefined as T : res.json();
}

function ImportForm({source,close,saved,local}:{local:boolean;source?:Source;close:()=>void;saved:(id:string)=>void}) {
  const [name,setName]=useState(source?.name??"");
  const [text,setText]=useState("");
  const [url,setUrl]=useState("");
  async function loadUrl(){
    setBusy(true);setError("");
    try{
      const address=new URL(url);
      if(address.protocol!=="https:"||address.password||address.username||address.search)throw Error(t("URL HTTPS sans identifiants ni paramètres requise"));
      const res=await fetch(address,{credentials:"omit",redirect:"error",referrerPolicy:"no-referrer"});
      if(!res.ok)throw Error(t("Lecture impossible"));
      const raw=await res.text();
      if(raw.length>2000000||!JSON.parse(raw).openapi)throw Error(t("Document OpenAPI 3 JSON attendu, 2 Mo maximum"));
      setText(raw);if(!name)setName(address.hostname);
    }catch{setError(t("Lecture impossible. Utilisez un fichier OpenAPI JSON si ce service refuse l’accès depuis le navigateur."));}
    finally{setBusy(false)}
  }
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  async function save(){
    setBusy(true);
    try {
      const document=JSON.parse(text);
      const data=await request<{id:string}>(source?"environments/"+source.id:"environments",source?"PUT":"POST",{name,document});
      saved(source?.id??data.id);
    } catch(e) {setError(e instanceof SyntaxError?t("JSON invalide. Vérifiez le contenu du document."):String(e));}
    finally {setBusy(false);}
  }
  return <Card>
    <form onSubmit={e=>{e.preventDefault();void save();}}>
      <CardHeader>
        <CardTitle>{source?t("Remplacer la description"):local?t("Décrire un fichier local"):t("Importer une description")}</CardTitle>
        <CardDescription>{local?t("Seuls les noms des champs seront importés. Les lignes restent sur votre appareil."):t("Document OpenAPI 3 ou manifeste JSON, sans connexion : ses opérations servent de modèle sur le canevas. Pour appeler le service, utilisez « Connecter un service ».")}</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="env-name">{t("Nom")}</FieldLabel>
            <Input id="env-name" value={name} onChange={e=>setName(e.target.value)} maxLength={100} required placeholder={t("Ex. Gestion des stocks")} />
          </Field>
          <Field>
            {!local && <>
              <FieldLabel htmlFor="env-url">{t("Adresse publique du document OpenAPI")}</FieldLabel>
              <div className="flex flex-wrap gap-2"><Input id="env-url" className="min-w-40 flex-1" value={url} placeholder="https://…" onChange={e=>setUrl(e.target.value)}/>
                <Button type="button" disabled={busy||!url} onClick={loadUrl} variant="outline">{t("Lire les capacités")}</Button></div>
            </>}
            <FieldLabel htmlFor="env-file">{local?t("Fichier CSV ou JSON"):t("Ou choisir un fichier JSON")}</FieldLabel>
            <Input id="env-file" type="file" accept={local?".csv,.json":".json,application/json"} onChange={async e=>{
              const file=e.target.files?.[0];
              if(!file)return;
              if(file.size>2_000_000){setError(t("Fichier trop volumineux (2 Mo maximum)."));return;}
              setError("");setText("");
              try{const raw=await file.text();setText(local?localFields(file.name,raw):raw);}
              catch{setError(t("Fichier illisible. Vérifiez le format des champs."));return;}
              if(!name)setName(file.name.replace(/\.(csv|json)$/i,""));
            }}/>
          </Field>
          <Field data-invalid={!!error||undefined}>
            <FieldLabel htmlFor="env-json">{t("Description JSON")}</FieldLabel>
            <Textarea id="env-json" className="min-h-48 font-mono text-xs" value={text} onChange={e=>setText(e.target.value)} required placeholder='{"capabilities": […]}'/>
            <FieldDescription>{t("Vérifiez les champs avant de les associer à un projet.")}</FieldDescription>
            {error && <FieldError>{error}</FieldError>}
          </Field>
        </FieldGroup>
      </CardContent>
      <CardFooter className="mt-6 justify-end gap-2">
        <Button type="button" variant="outline" onClick={close}>{t("Annuler")}</Button>
        <Button disabled={busy || !text.trim() || !name.trim()}><UploadIcon/>{source?t("Remplacer les capacités"):t("Importer")}</Button>
      </CardFooter>
    </form>
  </Card>;
}

const AUTH_LABEL:Record<string,string>={bearer:t("jeton d’accès"),header:t("clé dans un en-tête"),query:t("clé dans l’adresse"),basic:t("identifiant et mot de passe")};
const AUTH_HELP:Record<string,string>={
  auto:t("School Agent lit dans le document comment le service attend sa clé."),
  bearer:t("La clé est envoyée comme jeton d’accès (en-tête « Authorization: Bearer »). C’est le cas le plus courant."),
  header:t("La clé est envoyée dans un en-tête dont le service donne le nom dans sa documentation."),
  query:t("La clé est ajoutée à l’adresse de chaque appel, sous le nom donné par le service."),
  basic:t("Identifiant et mot de passe du compte, envoyés à chaque appel."),
  none:t("Le service ne demande aucune clé."),
};

/** Retour de la connexion en un clic (lu avant que l’adresse soit nettoyée). */
const RETURN=new URLSearchParams(location.search);

type App={id:string;label:string;ready:boolean;callback:string};
/** Ce que l’utilisateur a choisi : un type de service. */
export type Pick={kind:string;provider?:string;title:string};
type Tile={id:string;title:string;text:string;pick?:Pick;app?:string};
const GROUPS:{title:string;tiles:Tile[]}[]=[
  {title:t("Bases de données"),tiles:[
    {id:"postgres",title:"PostgreSQL",text:t("Lire, ajouter, modifier les lignes de vos tables"),pick:{kind:"postgres",title:"PostgreSQL"}},
    {id:"mysql",title:"MySQL",text:t("Lire, ajouter, modifier les lignes de vos tables"),pick:{kind:"mysql",title:"MySQL"}},
    {id:"mariadb",title:"MariaDB",text:t("Lire, ajouter, modifier les lignes de vos tables"),pick:{kind:"mysql",title:"MariaDB"}},
  ]},
  {title:t("Emails et fichiers"),tiles:[
    {id:"smtp",title:t("Envoi d’emails"),text:t("Le serveur d’envoi de votre messagerie"),pick:{kind:"smtp",title:t("Envoi d’emails")}},
    {id:"s3",title:t("Stockage de fichiers"),text:t("Compatible S3 : OVHcloud, Scaleway, AWS…"),pick:{kind:"s3",title:t("Stockage de fichiers")}},
  ]},
  {title:t("Applications en un clic"),tiles:[
    {id:"slack",title:"Slack",text:t("Envoyer et lire des messages"),app:"slack"},
    {id:"github",title:"GitHub",text:t("Dépôts et tickets"),app:"github"},
    {id:"google",title:"Gmail",text:t("Chercher, lire et envoyer des emails"),app:"google"},
    {id:"notion",title:"Notion",text:t("Chercher, lire et remplir vos bases"),app:"notion"},
  ]},
  {title:t("Autres"),tiles:[
    {id:"openapi",title:t("Application en ligne"),text:t("Avec son adresse et sa clé (description OpenAPI)"),pick:{kind:"openapi",title:t("Application en ligne")}},
    {id:"mcp",title:t("Serveur MCP"),text:t("Ses outils deviennent des cartes"),pick:{kind:"mcp",title:t("Serveur MCP")}},
  ]},
];

/** Une tuile par type de service : un clic ouvre son formulaire, ou la connexion en un clic. */
function ServiceTiles({onPick}:{onPick:(p:Pick)=>void}) {
  const [apps,setApps]=useState<App[]>([]);
  useEffect(()=>{request<App[]>("apps").then(setApps).catch(()=>setApps([]));},[]);
  const tileClass="flex h-full items-start gap-3 rounded-xl border bg-card p-4 text-left transition-colors";
  const body=(tile:Tile,note?:string)=><>
    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-background"><Logo id={tile.id}/></span>
    <span className="grid gap-0.5">
      <span className="font-medium">{tile.title}</span>
      <span className="text-xs text-muted-foreground">{tile.text}</span>
      {note && <span className="text-xs text-amber-700 dark:text-amber-300">{note}</span>}
    </span>
  </>;
  return <div className="grid gap-6">
    {GROUPS.map(g=><section key={g.title} className="grid gap-2">
      <h2 className="text-sm font-medium text-muted-foreground">{g.title}</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {g.tiles.map(tile=>{
          if(tile.app){
            const ready=apps.find(a=>a.id===tile.app)?.ready;
            return ready
              ? <a key={tile.id} href={"/api/apps/"+tile.app+"/start"} className={cn(tileClass,"hover:bg-accent")}>{body(tile)}</a>
              : <div key={tile.id} aria-disabled className={cn(tileClass,"opacity-60")}>{body(tile,t("À activer sur le serveur"))}</div>;
          }
          return <button key={tile.id} type="button" onClick={()=>onPick(tile.pick!)} className={cn(tileClass,"hover:bg-accent")}>{body(tile)}</button>;
        })}
      </div>
    </section>)}
  </div>;
}

function ConnectForm({pick,close,saved}:{pick:Pick;close:()=>void;saved:(id:string)=>void}) {
  const kind=pick.kind;
  const [name,setName]=useState("");
  const [url,setUrl]=useState("");
  const [token,setToken]=useState("");
  const [db,setDb]=useState({host:"",port:"",database:"",user:""});
  const [authMode,setAuthMode]=useState(pick.kind==="mcp"?"bearer":"auto");
  const [authName,setAuthName]=useState("");
  const [login,setLogin]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const isDb=kind==="postgres"||kind==="mysql";
  const [mail,setMail]=useState({host:"",port:"",user:"",from:"",tls:"starttls"});
  const [store,setStore]=useState({endpoint:"",bucket:"",region:"",key:""});
  const ready=name.trim()&&(
    kind==="smtp"?mail.host.trim()&&mail.from.trim():
    kind==="s3"?store.endpoint.trim()&&store.bucket.trim()&&store.key.trim()&&token:
    isDb?db.host.trim()&&db.database.trim()&&db.user.trim():
    url.trim()&&(!["header","query"].includes(authMode)||authName.trim())&&(authMode!=="basic"||login.trim()));
  async function save(){
    setBusy(true);setError("");
    try{
      const secret=authMode==="none"?"":authMode==="basic"?login+":"+token:token;
      const auth={mode:authMode==="none"?"":authMode,name:authName.trim()};
      const body=kind==="smtp"?{name,kind,token,host:mail.host,port:mail.port?Number(mail.port):undefined,user:mail.user,from:mail.from,tls:mail.tls}:
        kind==="s3"?{name,kind,token,endpoint:store.endpoint,bucket:store.bucket,region:store.region,user:store.key}:
        isDb?{name,kind,token,host:db.host,port:db.port?Number(db.port):undefined,database:db.database,user:db.user}:{name,kind,url,token:secret,auth};
      const data=await request<{id:string;total:number;auth?:{mode:string;name:string}}>("services","POST",body);
      toast.success(t("« {0} » connecté · {1} opération{2} trouvée{3}", name, data.total, data.total>1?"s":"", data.total>1?"s":"")+(authMode==="auto"&&data.auth?.mode?t(" · identification : {0}", AUTH_LABEL[data.auth.mode]??data.auth.mode):""));
      saved(data.id);
    }catch(e){setError(t(e instanceof Error?e.message:String(e)));}
    finally{setBusy(false);}
  }
  return <Card>
    <form onSubmit={e=>{e.preventDefault();void save();}}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Logo id={pick.provider??(pick.title==="MariaDB"?"mariadb":pick.kind)}/>{pick.title}</CardTitle>
        <CardDescription>{t("School Agent lit la liste des opérations du service. Ensuite, chaque opération devient une carte utilisable dans vos projets : les lectures s’exécutent directement, les écritures attendent une validation (ou passent par l’automatisation bornée).")}</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="svc-name">{t("Nom")}</FieldLabel>
            <Input id="svc-name" value={name} onChange={e=>setName(e.target.value)} maxLength={120} required placeholder={t("Ex. Boutique, CRM, Stocks")} />
          </Field>
          {kind==="smtp" ? <>
          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <Field>
              <FieldLabel htmlFor="svc-smtp-host">{t("Serveur d’envoi")}</FieldLabel>
              <Input id="svc-smtp-host" value={mail.host} onChange={e=>setMail({...mail,host:e.target.value})} required placeholder={t("Ex. ssl0.ovh.net, smtp.gmail.com")} />
            </Field>
            <Field>
              <FieldLabel htmlFor="svc-smtp-port">{t("Port")}</FieldLabel>
              <Input id="svc-smtp-port" inputMode="numeric" value={mail.port} onChange={e=>setMail({...mail,port:e.target.value.replace(/\D/g,"")})} placeholder={mail.tls==="tls"?"465":"587"} />
            </Field>
          </div>
          <Field>
            <FieldLabel>{t("Sécurité")}</FieldLabel>
            <Select value={mail.tls} onValueChange={v=>setMail({...mail,tls:v})}>
              <SelectTrigger className="w-full" aria-label={t("Sécurité")}><SelectValue/></SelectTrigger>
              <SelectContent>
                <SelectItem value="starttls">{t("STARTTLS (port 587, le plus courant)")}</SelectItem>
                <SelectItem value="tls">{t("TLS direct (port 465)")}</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-smtp-from">{t("Expéditeur")}</FieldLabel>
            <Input id="svc-smtp-from" value={mail.from} onChange={e=>setMail({...mail,from:e.target.value})} required placeholder={t("Ex. Boutique <ventes@exemple.fr>")} />
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-smtp-user">{t("Identifiant")}</FieldLabel>
            <Input id="svc-smtp-user" autoComplete="off" value={mail.user} onChange={e=>setMail({...mail,user:e.target.value})} placeholder={t("Souvent l’adresse email elle-même")} />
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-smtp-pass">{t("Mot de passe")}</FieldLabel>
            <Input id="svc-smtp-pass" type="password" autoComplete="new-password" value={token} onChange={e=>setToken(e.target.value)} />
            <FieldDescription>{t("Chiffré sur le serveur. Donne la carte « Envoyer un email », qui attend une validation avant chaque envoi.")}</FieldDescription>
          </Field>
          </> : kind==="s3" ? <>
          <Field>
            <FieldLabel htmlFor="svc-s3-endpoint">{t("Adresse du stockage")}</FieldLabel>
            <Input id="svc-s3-endpoint" type="url" value={store.endpoint} onChange={e=>setStore({...store,endpoint:e.target.value})} required placeholder={t("Ex. https://s3.gra.io.cloud.ovh.net")} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="svc-s3-bucket">{t("Compartiment")}</FieldLabel>
              <Input id="svc-s3-bucket" value={store.bucket} onChange={e=>setStore({...store,bucket:e.target.value})} required placeholder={t("Ex. factures")} />
            </Field>
            <Field>
              <FieldLabel htmlFor="svc-s3-region">{t("Région")}</FieldLabel>
              <Input id="svc-s3-region" value={store.region} onChange={e=>setStore({...store,region:e.target.value})} placeholder={t("Ex. gra, fr-par")} />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="svc-s3-key">{t("Clé d’accès")}</FieldLabel>
            <Input id="svc-s3-key" autoComplete="off" value={store.key} onChange={e=>setStore({...store,key:e.target.value})} required />
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-s3-secret">{t("Clé secrète")}</FieldLabel>
            <Input id="svc-s3-secret" type="password" autoComplete="new-password" value={token} onChange={e=>setToken(e.target.value)} required />
            <FieldDescription>{t("Chiffrée sur le serveur. Donne les cartes lister, lire, déposer et supprimer un fichier ; déposer et supprimer attendent une validation.")}</FieldDescription>
          </Field>
          </> : isDb ? <>
          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <Field>
              <FieldLabel htmlFor="svc-host">{t("Adresse du serveur")}</FieldLabel>
              <Input id="svc-host" value={db.host} onChange={e=>setDb({...db,host:e.target.value})} required placeholder={t("db.exemple.fr")} />
            </Field>
            <Field>
              <FieldLabel htmlFor="svc-port">{t("Port")}</FieldLabel>
              <Input id="svc-port" inputMode="numeric" value={db.port} onChange={e=>setDb({...db,port:e.target.value.replace(/\D/g,"")})} placeholder={kind==="postgres"?"5432":"3306"} />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="svc-db">{t("Nom de la base")}</FieldLabel>
            <Input id="svc-db" value={db.database} onChange={e=>setDb({...db,database:e.target.value})} required placeholder={t("Ex. boutique")} />
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-user">{t("Utilisateur")}</FieldLabel>
            <Input id="svc-user" autoComplete="off" value={db.user} onChange={e=>setDb({...db,user:e.target.value})} required />
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-pass">{t("Mot de passe")}</FieldLabel>
            <Input id="svc-pass" type="password" autoComplete="new-password" value={token} onChange={e=>setToken(e.target.value)} />
            <FieldDescription>{t("Chiffré sur le serveur, jamais réaffiché. Chaque table donne des cartes : lire, ajouter, modifier, supprimer. Les trois derniers attendent une validation.")}</FieldDescription>
          </Field>
          </> : <>
          <Field>
            <FieldLabel htmlFor="svc-url">{kind==="mcp"?t("Adresse du serveur MCP"):t("Adresse du document OpenAPI")}</FieldLabel>
            <Input id="svc-url" type="url" value={url} onChange={e=>setUrl(e.target.value)} required placeholder={kind==="mcp"?"https://exemple.com/mcp":"https://api.exemple.com/openapi.json"} />
            <FieldDescription>{kind==="mcp"?t("Serveur MCP en HTTP (Streamable HTTP)."):t("Les appels partiront de l’adresse indiquée dans « servers » du document, sinon de son domaine.")}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t("Identification")}</FieldLabel>
            <Select value={authMode} onValueChange={setAuthMode}>
              <SelectTrigger className="w-full" aria-label={t("Identification")}><SelectValue/></SelectTrigger>
              <SelectContent>
                {kind==="openapi" && <SelectItem value="auto">{t("Automatique (lue dans le document)")}</SelectItem>}
                <SelectItem value="bearer">{t("Jeton d’accès")}</SelectItem>
                <SelectItem value="header">{t("Clé dans un en-tête nommé")}</SelectItem>
                <SelectItem value="query">{t("Clé dans l’adresse")}</SelectItem>
                <SelectItem value="basic">{t("Identifiant et mot de passe")}</SelectItem>
                <SelectItem value="none">{t("Aucune (service public)")}</SelectItem>
              </SelectContent>
            </Select>
            <FieldDescription>{AUTH_HELP[authMode]}</FieldDescription>
          </Field>
          {(authMode==="header"||authMode==="query") && <Field>
            <FieldLabel htmlFor="svc-auth-name">{authMode==="header"?t("Nom de l’en-tête"):t("Nom du paramètre")}</FieldLabel>
            <Input id="svc-auth-name" value={authName} onChange={e=>setAuthName(e.target.value)} required placeholder={authMode==="header"?t("Ex. X-API-Key"):t("Ex. api_key")} />
          </Field>}
          {authMode==="basic" && <Field>
            <FieldLabel htmlFor="svc-login">{t("Identifiant")}</FieldLabel>
            <Input id="svc-login" autoComplete="off" value={login} onChange={e=>setLogin(e.target.value)} required />
          </Field>}
          {authMode!=="none" && <Field>
            <FieldLabel htmlFor="svc-token">{authMode==="basic"?t("Mot de passe"):authMode==="auto"?t("Clé (facultative)"):t("Clé")}</FieldLabel>
            <Input id="svc-token" type="password" autoComplete="new-password" value={token} onChange={e=>setToken(e.target.value)} />
            <FieldDescription>{t("Chiffrée sur le serveur, jamais réaffichée.")}</FieldDescription>
          </Field>}
          </>}
          {error && <FieldError>{error}</FieldError>}
        </FieldGroup>
      </CardContent>
      <CardFooter className="mt-6 justify-end gap-2">
        <Button type="button" variant="outline" onClick={close}>{t("Retour aux services")}</Button>
        <Button disabled={busy||!ready}><PlugIcon/>{busy?t("Connexion…"):t("Connecter")}</Button>
      </CardFooter>
    </form>
  </Card>;
}

const ALL="__all__";

export function Services({user,projectId,onLogout}:{user:User;projectId?:string;onLogout:()=>void}) {
  const [local,setLocal]=useState(false);
  const [connecting,setConnecting]=useState(false);
  const [pick,setPick]=useState<Pick|null>(null);
  const [sources,setSources]=useState<Source[]>();
  const [projects,setProjects]=useState<Project[]>([]);
  const [selected,setSelected]=useState("");
  const [items,setItems]=useState<Item[]>([]);
  const [type,setType]=useState("");
  const [query,setQuery]=useState("");
  const [error,setError]=useState("");
  const [edit,setEdit]=useState<Source|null|undefined>();
  const [refresh,setRefresh]=useState(0);
  const [limit,setLimit]=useState(50);
  const current=sources?.find(s=>s.id===selected)??sources?.find(s=>projectId&&s.projects.includes(projectId))??sources?.[0];
  const project=projects.find(p=>p.id===projectId);
  useEffect(()=>{
    const ok=RETURN.get("app_ok"),bad=RETURN.get("app_error");
    if(ok){setSelected(ok);toast.success(t("Application connectée · ses cartes sont prêtes"));}
    if(bad)toast.error(bad);
    RETURN.delete("app_ok");RETURN.delete("app_error");
    if(location.search)history.replaceState(null,"",location.pathname+location.hash);
  },[]);
  useEffect(()=>{
    let active=true;
    const load=()=>Promise.all([request<Source[]>("environments"),api.projects()]).then(([rows,p])=>{
      if(active){setSources(rows);setProjects(p);}
    }).catch(e=>{if(active)setError(String(e));});
    void load();
    const timer=setInterval(load,20000);
    return ()=>{active=false;clearInterval(timer);};
  },[refresh]);
  useEffect(()=>{
    setQuery("");setType("");setLimit(50);setItems([]);
    if(!current)return;
    let active=true;
    request<Item[]>("environments/"+current.id).then(values=>{if(active)setItems(values);}).catch(e=>{if(active)setError(String(e));});
    return ()=>{active=false;};
  },[current?.id,current?.revision]);
  function reload(){setError("");setRefresh(v=>v+1);}
  async function toggle(id:string,checked:boolean){
    if(!current)return;
    try{await request("projects/"+id+"/environments/"+current.id,checked?"PUT":"DELETE");reload();}catch(e){setError(String(e));}
  }
  async function resync(){
    if(!current)return;
    try{await request("services/"+current.id+"/refresh","POST");toast.success(t("Opérations mises à jour"));reload();}
    catch(e){toast.error(t(e instanceof Error?e.message:String(e)));}
  }
  async function remove(){
    if(!current||!confirm(t("Supprimer « {0} » et le retirer de tous ses projets ?", current.name)))return;
    try{await request("environments/"+current.id,"DELETE");setSelected("");reload();}catch(e){setError(String(e));}
  }
  const visible=items.filter(i=>(!type||i.kind===type)&&JSON.stringify(i).toLowerCase().includes(query.trim().toLowerCase()));
  const byId=new Map(items.map(item=>[item.id,item]));
  const openConnect=()=>{setEdit(undefined);setPick(null);setConnecting(true);};
  const choose=(p:Pick)=>{setEdit(undefined);setPick(p);setConnecting(true);};
  const openImport=(file:boolean)=>{setConnecting(false);setLocal(file);setEdit(null);};
  return <AppShell user={user} section="services" title={t("Services")} onLogout={onLogout} actions={<>
    {projectId && <Button variant="ghost" asChild><a href={"#/p/"+projectId}><ArrowLeftIcon/>{project?.name??t("Retour au projet")}</a></Button>}
    {!!sources?.length && <Button onClick={openConnect}><PlusIcon/>{t(" Connecter un service")}</Button>}
  </>}>
    <p className="max-w-2xl text-sm text-muted-foreground">{t("Les services sont ce que vos projets utilisent : une base de données (PostgreSQL, MySQL, MariaDB), un envoi d’emails, un stockage de fichiers, une application en ligne (boutique, CRM…) ou un serveur MCP. Ajoutez-en un, cochez les projets qui l’utilisent, puis glissez ses cartes dans le projet. Pour qu’un assistant (Claude, ChatGPT) pilote School Agent, voyez ")}<a className="underline" href="#/connectors">{t("Connecteurs")}</a>.</p>
    {error && <Alert variant="destructive"><AlertDescription className="flex items-center gap-3">{error}<Button size="sm" variant="outline" onClick={reload}>{t("Réessayer")}</Button></AlertDescription></Alert>}
    <div className={cn("grid items-start gap-6",!!sources?.length && "lg:grid-cols-[260px_minmax(0,1fr)]")}>
      {!!sources?.length && <Card className="gap-2 py-3">
        <CardHeader className="px-3"><CardDescription>{t("Services · ")}{sources?.length??"…"}</CardDescription></CardHeader>
        <CardContent className="grid gap-1 px-2">
          {!sources && <Skeleton className="h-16"/>}
          {sources?.map(s=>{
            const on=s.id===current?.id && edit===undefined && !connecting;
            return <button key={s.id} aria-pressed={on} onClick={()=>{setSelected(s.id);setEdit(undefined);setConnecting(false);}}
              className={cn("grid gap-0.5 rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-accent",on&&"bg-accent")}>
              <span className="font-medium">{s.name}</span>
              <span className="text-xs text-muted-foreground">{label(s.kind)} · {s.total}{t(" opération")}{s.total>1?"s":""} {s.error?"· Indisponible":s.url||s.managed?t("· Connecté"):t("· Description seule")}</span>
            </button>;
          })}
          <div className="mt-2 grid gap-1 border-t px-1 pt-3">
            <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" onClick={()=>openImport(false)}><BracesIcon/>{t(" Importer une description")}</Button>
            <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" onClick={()=>openImport(true)}><FileSpreadsheetIcon/>{t(" Champs d’un fichier local")}</Button>
          </div>
        </CardContent>
      </Card>}
      <div className="min-w-0">
        {connecting && pick ? <ConnectForm key={pick.title} pick={pick} close={()=>setPick(null)} saved={id=>{setSelected(id);setConnecting(false);setPick(null);reload();}}/> :
        edit!==undefined ? <ImportForm local={local&&!edit} key={edit?.id??(local?"file":"api")} source={edit??undefined} close={()=>setEdit(undefined)} saved={id=>{setSelected(id);setEdit(undefined);reload();}}/> :
        !sources ? <Skeleton className="h-64"/> : connecting || !current ? <div className="grid gap-6">
          <ServiceTiles onPick={choose}/>
          <p className="text-sm text-muted-foreground">{t("Sans connexion : ")}<button type="button" className="underline" onClick={()=>openImport(false)}>{t("importer une description")}</button>{t(" ou ")}<button type="button" className="underline" onClick={()=>openImport(true)}>{t("les champs d’un fichier local")}</button>{t(", pour préparer un projet avant d’avoir l’accès.")}</p>
        </div> : <Card>
          <CardHeader>
            <CardTitle>{current.name}</CardTitle>
            <CardDescription className="grid gap-1">
              <span>{current.url||current.managed?t("Connecté"):t("Description seule (pas d’appel possible)")}{t(" · mis à jour ")}{current.syncedAt ? new Date(current.syncedAt).toLocaleString(locale):"jamais"}</span>
              {current.url && <span className="flex flex-wrap items-center gap-2 break-all"><code className="text-xs">{current.url}</code>{current.hasKey && <Badge variant="outline"><KeyRoundIcon/>{t(" Clé enregistrée")}{current.auth?.mode&&AUTH_LABEL[current.auth.mode]?" · "+AUTH_LABEL[current.auth.mode]:""}</Badge>}</span>}
            </CardDescription>
            <CardAction><Badge variant="secondary">{label(current.kind)} · v{current.revision}</Badge></CardAction>
          </CardHeader>
          <CardContent className="grid gap-4">
            {current.error && <Alert><AlertDescription>{current.error}{t(" Les données affichées peuvent être anciennes.")}</AlertDescription></Alert>}
            <Collapsible defaultOpen={!!projectId||!current.projects.length} className="rounded-lg border p-3">
              <CollapsibleTrigger className="text-sm font-medium">{t("Projets qui utilisent ce service · ")}{current.projects.length}</CollapsibleTrigger>
              <CollapsibleContent className="grid gap-2 pt-3">
                {!projects.length && <p className="text-sm text-muted-foreground">{t("Créez d’abord un projet pour y utiliser ce service.")}</p>}
                {projects.map(p=><Label key={p.id} className="font-normal">
                  <Checkbox disabled={p.role==="reader" || (!current.owned && !current.projects.includes(p.id))} checked={current.projects.includes(p.id)} onCheckedChange={v=>toggle(p.id,v===true)}/>{p.name}
                </Label>)}
              </CollapsibleContent>
            </Collapsible>
            <div className="flex flex-wrap gap-2">
              <Input type="search" className="min-w-48 flex-1" value={query} aria-label={t("Rechercher une opération")} placeholder={t("Rechercher une opération ou un champ")} onChange={e=>setQuery(e.target.value)}/>
              <Select value={type||ALL} onValueChange={v=>setType(v===ALL?"":v)}>
                <SelectTrigger className="w-44" aria-label={t("Type")}><SelectValue/></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t("Tous les types")}</SelectItem>
                  {[...new Set(items.map(i=>i.kind))].map(k=><SelectItem key={k} value={k}>{label(k)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">{visible.length}{t(" élément")}{visible.length===1?"":"s"}</p>
            <div className="divide-y rounded-lg border">
              {visible.slice(0,limit).map(i=><Collapsible key={i.id} className="px-3 py-2 text-sm">
                <CollapsibleTrigger className="flex w-full items-center gap-3 text-left">
                  <Badge variant="outline" className="w-24 justify-center">{label(i.kind)}</Badge>
                  {i.kind==="action" && <span className="card-icon" style={{background:operationIcon(i.id,i.access).color}}><Icon name={operationIcon(i.id,i.access).icon} size={12} color="#fff"/></span>}
                  <span className="font-medium">{i.name}</span>
                  {i.kind==="action" && (i.access==="read"
                    ? <Badge variant="secondary" className="ml-auto">{t("Lecture")}</Badge>
                    : <Badge variant="outline" className="ml-auto border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-300">{t("Écriture · validation")}</Badge>)}
                  {i.state && <span className="text-blue-600 dark:text-blue-400">{i.state}</span>}
                </CollapsibleTrigger>
                <CollapsibleContent className="grid gap-1 pt-2 pl-27 text-muted-foreground">
                  {i.description && <p>{i.description}</p>}
                  <p className="text-xs">{i.id}</p>
                  {!!i.fields?.length && <p>{t("Champs · ")}{i.fields.join(", ")}</p>}
                  {!!i.related?.length && <p>{t("Relations · ")}{i.related.map(id=>byId.get(id)?.name??id).join(", ")}</p>}
                </CollapsibleContent>
              </Collapsible>)}
            </div>
            {visible.length>limit && <Button variant="outline" onClick={()=>setLimit(n=>n+50)}>{t("Afficher la suite")}</Button>}
          </CardContent>
          {current.owned && !current.managed && <CardFooter className="gap-2">
            {current.url ? <Button variant="outline" onClick={resync}><RefreshCwIcon/>{t(" Relire les opérations")}</Button>
              : <Button variant="outline" onClick={()=>setEdit(current)}>{t("Mettre à jour")}</Button>}
            <Button variant="ghost" className="text-destructive" onClick={remove}>{t("Supprimer")}</Button>
          </CardFooter>}
        </Card>}
      </div>
    </div>
  </AppShell>;
}
