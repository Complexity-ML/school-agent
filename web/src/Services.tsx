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

type Source = {
  id:string; name:string; kind:string; owned:boolean; managed:boolean; total:number; url:string|null; hasKey:boolean; auth?:{mode:string;name:string}|null;
  syncedAt:string|null; revision:number; error:string|null; projects:string[];
};
type Item = { id:string; name:string; kind:string; description?:string; state?:string; fields?:string[]; related?:string[]; access?:string };
const names = new Map(Object.entries({postgres:"PostgreSQL",mysql:"MySQL / MariaDB",smtp:"Envoi d’emails",cloud:"Infra cloud",app:"Application connectée",s3:"Stockage de fichiers",resource:"Données",action:"Opération",event:"Événement",prompt:"Consigne",openapi:"API",mcp:"Serveur MCP",manifest:"Description",push:"Connecteur local"}));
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
    if(quoted)throw Error("En-tête CSV incomplet");
    fields.push(value.trim());
  }else{
    const parsed=JSON.parse(text);
    const rows=Array.isArray(parsed)?parsed:[parsed];
    if(rows.some(r=>!r||typeof r!=="object"||Array.isArray(r)))throw Error("Objet JSON ou liste d’objets attendue");
    fields=[...new Set(rows.flatMap(r=>Object.keys(r)))];
  }
  if(!fields.length||fields.some(k=>!k))throw Error("Aucun champ exploitable");
  return JSON.stringify({capabilities:[{id:fileName,kind:"resource",name:fileName.replace(/\.[^.]+$/,""),fields}]},null,2);
}
async function request<T>(path="",method="GET",body?:unknown):Promise<T>{
  const res=await fetch("/api/"+path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  if(!res.ok) throw Error((await res.json().catch(()=>({}))).error ?? "Opération impossible ("+res.status+")");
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
      if(address.protocol!=="https:"||address.password||address.username||address.search)throw Error("URL HTTPS sans identifiants ni paramètres requise");
      const res=await fetch(address,{credentials:"omit",redirect:"error",referrerPolicy:"no-referrer"});
      if(!res.ok)throw Error("Lecture impossible");
      const raw=await res.text();
      if(raw.length>2000000||!JSON.parse(raw).openapi)throw Error("Document OpenAPI 3 JSON attendu, 2 Mo maximum");
      setText(raw);if(!name)setName(address.hostname);
    }catch{setError("Lecture impossible. Utilisez un fichier OpenAPI JSON si ce service refuse l’accès depuis le navigateur.");}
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
    } catch(e) {setError(e instanceof SyntaxError?"JSON invalide. Vérifiez le contenu du document.":String(e));}
    finally {setBusy(false);}
  }
  return <Card>
    <form onSubmit={e=>{e.preventDefault();void save();}}>
      <CardHeader>
        <CardTitle>{source?"Remplacer la description":local?"Décrire un fichier local":"Importer une description"}</CardTitle>
        <CardDescription>{local?"Seuls les noms des champs seront importés. Les lignes restent sur votre appareil.":"Document OpenAPI 3 ou manifeste JSON, sans connexion : ses opérations servent de modèle sur le canevas. Pour appeler le service, utilisez « Connecter un service »."}</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="env-name">Nom</FieldLabel>
            <Input id="env-name" value={name} onChange={e=>setName(e.target.value)} maxLength={100} required placeholder="Ex. Gestion des stocks" />
          </Field>
          <Field>
            {!local && <>
              <FieldLabel htmlFor="env-url">Adresse publique du document OpenAPI</FieldLabel>
              <div className="flex flex-wrap gap-2"><Input id="env-url" className="min-w-40 flex-1" value={url} placeholder="https://…" onChange={e=>setUrl(e.target.value)}/>
                <Button type="button" disabled={busy||!url} onClick={loadUrl} variant="outline">Lire les capacités</Button></div>
            </>}
            <FieldLabel htmlFor="env-file">{local?"Fichier CSV ou JSON":"Ou choisir un fichier JSON"}</FieldLabel>
            <Input id="env-file" type="file" accept={local?".csv,.json":".json,application/json"} onChange={async e=>{
              const file=e.target.files?.[0];
              if(!file)return;
              if(file.size>2_000_000){setError("Fichier trop volumineux (2 Mo maximum).");return;}
              setError("");setText("");
              try{const raw=await file.text();setText(local?localFields(file.name,raw):raw);}
              catch{setError("Fichier illisible. Vérifiez le format des champs.");return;}
              if(!name)setName(file.name.replace(/\.(csv|json)$/i,""));
            }}/>
          </Field>
          <Field data-invalid={!!error||undefined}>
            <FieldLabel htmlFor="env-json">Description JSON</FieldLabel>
            <Textarea id="env-json" className="min-h-48 font-mono text-xs" value={text} onChange={e=>setText(e.target.value)} required placeholder='{"capabilities": […]}'/>
            <FieldDescription>Vérifiez les champs avant de les associer à un projet.</FieldDescription>
            {error && <FieldError>{error}</FieldError>}
          </Field>
        </FieldGroup>
      </CardContent>
      <CardFooter className="mt-6 justify-end gap-2">
        <Button type="button" variant="outline" onClick={close}>Annuler</Button>
        <Button disabled={busy || !text.trim() || !name.trim()}><UploadIcon/>{source?"Remplacer les capacités":"Importer"}</Button>
      </CardFooter>
    </form>
  </Card>;
}

const AUTH_LABEL:Record<string,string>={bearer:"jeton d’accès",header:"clé dans un en-tête",query:"clé dans l’adresse",basic:"identifiant et mot de passe"};
const AUTH_HELP:Record<string,string>={
  auto:"School Agent lit dans le document comment le service attend sa clé.",
  bearer:"La clé est envoyée comme jeton d’accès (en-tête « Authorization: Bearer »). C’est le cas le plus courant.",
  header:"La clé est envoyée dans un en-tête dont le service donne le nom dans sa documentation.",
  query:"La clé est ajoutée à l’adresse de chaque appel, sous le nom donné par le service.",
  basic:"Identifiant et mot de passe du compte, envoyés à chaque appel.",
  none:"Le service ne demande aucune clé.",
};

/** Retour de la connexion en un clic (lu avant que l’adresse soit nettoyée). */
const RETURN=new URLSearchParams(location.search);

type App={id:string;label:string;ready:boolean;callback:string};
/** Ce que l’utilisateur a choisi : un type de service (et un fournisseur cloud). */
export type Pick={kind:string;provider?:string;title:string};
type Tile={id:string;title:string;text:string;pick?:Pick;app?:string};
const GROUPS:{title:string;tiles:Tile[]}[]=[
  {title:"Bases de données",tiles:[
    {id:"postgres",title:"PostgreSQL",text:"Lire, ajouter, modifier les lignes de vos tables",pick:{kind:"postgres",title:"PostgreSQL"}},
    {id:"mysql",title:"MySQL",text:"Lire, ajouter, modifier les lignes de vos tables",pick:{kind:"mysql",title:"MySQL"}},
    {id:"mariadb",title:"MariaDB",text:"Lire, ajouter, modifier les lignes de vos tables",pick:{kind:"mysql",title:"MariaDB"}},
  ]},
  {title:"Emails et fichiers",tiles:[
    {id:"smtp",title:"Envoi d’emails",text:"Le serveur d’envoi de votre messagerie",pick:{kind:"smtp",title:"Envoi d’emails"}},
    {id:"s3",title:"Stockage de fichiers",text:"Compatible S3 : OVHcloud, Scaleway, AWS…",pick:{kind:"s3",title:"Stockage de fichiers"}},
  ]},
  {title:"Infra cloud",tiles:[
    {id:"ovh",title:"OVHcloud",text:"Créer et supprimer des ressources, après validation",pick:{kind:"cloud",provider:"ovh",title:"OVHcloud"}},
    {id:"aws",title:"AWS",text:"Créer et supprimer des ressources, après validation",pick:{kind:"cloud",provider:"aws",title:"AWS"}},
    {id:"scaleway",title:"Scaleway",text:"Créer et supprimer des ressources, après validation",pick:{kind:"cloud",provider:"scaleway",title:"Scaleway"}},
  ]},
  {title:"Applications en un clic",tiles:[
    {id:"slack",title:"Slack",text:"Envoyer et lire des messages",app:"slack"},
    {id:"github",title:"GitHub",text:"Dépôts et tickets",app:"github"},
    {id:"google",title:"Gmail",text:"Chercher, lire et envoyer des emails",app:"google"},
    {id:"notion",title:"Notion",text:"Chercher, lire et remplir vos bases",app:"notion"},
  ]},
  {title:"Autres",tiles:[
    {id:"openapi",title:"Application en ligne",text:"Avec son adresse et sa clé (description OpenAPI)",pick:{kind:"openapi",title:"Application en ligne"}},
    {id:"mcp",title:"Serveur MCP",text:"Ses outils deviennent des cartes",pick:{kind:"mcp",title:"Serveur MCP"}},
  ]},
];

/** Une tuile par type de service : un clic ouvre son formulaire, ou la connexion en un clic. */
function ServiceTiles({onPick}:{onPick:(p:Pick)=>void}) {
  const [apps,setApps]=useState<App[]>([]);
  useEffect(()=>{request<App[]>("apps").then(setApps).catch(()=>setApps([]));},[]);
  const tileClass="flex h-full items-start gap-3 rounded-xl border bg-card p-4 text-left transition-colors";
  const body=(t:Tile,note?:string)=><>
    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-background"><Logo id={t.id}/></span>
    <span className="grid gap-0.5">
      <span className="font-medium">{t.title}</span>
      <span className="text-xs text-muted-foreground">{t.text}</span>
      {note && <span className="text-xs text-amber-700 dark:text-amber-300">{note}</span>}
    </span>
  </>;
  return <div className="grid gap-6">
    {GROUPS.map(g=><section key={g.title} className="grid gap-2">
      <h2 className="text-sm font-medium text-muted-foreground">{g.title}</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {g.tiles.map(t=>{
          if(t.app){
            const ready=apps.find(a=>a.id===t.app)?.ready;
            return ready
              ? <a key={t.id} href={"/api/apps/"+t.app+"/start"} className={cn(tileClass,"hover:bg-accent")}>{body(t)}</a>
              : <div key={t.id} aria-disabled className={cn(tileClass,"opacity-60")}>{body(t,"À activer sur le serveur")}</div>;
          }
          return <button key={t.id} type="button" onClick={()=>onPick(t.pick!)} className={cn(tileClass,"hover:bg-accent")}>{body(t)}</button>;
        })}
      </div>
    </section>)}
  </div>;
}

/** Infra cloud : clés de chaque fournisseur et exemple de départ (modifiable). */
const CLOUDS:Record<string,{label:string;region:string;regionHelp:string;keys:[string,string][];help:string;example:string}>={
  ovh:{label:"OVHcloud",region:"ovh-eu",regionHelp:"ovh-eu pour l’Europe.",
    keys:[["application_key","Clé d’application"],["application_secret","Secret d’application"],["consumer_key","Clé client"]],
    help:"Créez les trois clés sur www.ovh.com/auth/api/createToken avec les droits GET, POST, PUT et DELETE sur /cloud/*.",
    example:`variable "projet" {
  type        = string
  description = "Identifiant du projet Public Cloud"
}
variable "nom" {
  type = string
}
resource "ovh_cloud_project_storage" "fichiers" {
  service_name = var.projet
  region_name  = "GRA"
  name         = var.nom
}`},
  aws:{label:"AWS",region:"eu-west-3",regionHelp:"eu-west-3 pour Paris.",
    keys:[["access_key","Clé d’accès"],["secret_key","Clé secrète"]],
    help:"Créez une clé d’accès dans la console AWS (IAM, utilisateur dédié à School Agent).",
    example:`variable "nom" {
  type = string
}
resource "aws_s3_bucket" "fichiers" {
  bucket = var.nom
}`},
  scaleway:{label:"Scaleway",region:"fr-par",regionHelp:"fr-par pour Paris.",
    keys:[["access_key","Clé d’accès"],["secret_key","Clé secrète"],["project_id","Identifiant du projet"]],
    help:"Créez une clé d’API dans la console Scaleway (Identity and Access Management).",
    example:`variable "nom" {
  type = string
}
resource "scaleway_object_bucket" "fichiers" {
  name = var.nom
}`},
};

/** Code de l’infra d’un service cloud : ce que le service doit créer. */
function InfraCode({id,saved}:{id:string;saved:()=>void}) {
  const [code,setCode]=useState<string>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{request<{code:string}>("services/"+id+"/infra").then(d=>setCode(d.code)).catch(e=>setError(String(e)));},[id]);
  async function save(){
    setBusy(true);setError("");
    try{await request("services/"+id+"/infra","PUT",{code});toast.success("Infra enregistrée · cartes mises à jour");saved();}
    catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setBusy(false);}
  }
  return <Collapsible className="rounded-lg border p-3">
    <CollapsibleTrigger className="text-sm font-medium">Infra souhaitée (code OpenTofu)</CollapsibleTrigger>
    <CollapsibleContent className="grid gap-2 pt-3">
      {code===undefined ? <Skeleton className="h-40"/> : <Textarea aria-label="Infra souhaitée" className="min-h-56 font-mono text-xs" value={code} onChange={e=>setCode(e.target.value)} spellCheck={false}/>}
      <p className="text-xs text-muted-foreground">Rien ne change dans le cloud en enregistrant. Utilisez la carte « Prévoir les changements d’infra », puis « Appliquer » après validation.</p>
      {error && <FieldError>{error}</FieldError>}
      <div><Button size="sm" disabled={busy||code===undefined} onClick={save}>{busy?"Vérification…":"Enregistrer"}</Button></div>
    </CollapsibleContent>
  </Collapsible>;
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
  const provider=pick.provider??"ovh";
  const [cloud,setCloud]=useState({provider,region:"",code:CLOUDS[provider].example,keys:{} as Record<string,string>});
  const cloudInfo=CLOUDS[cloud.provider];
  const ready=name.trim()&&(
    kind==="smtp"?mail.host.trim()&&mail.from.trim():
    kind==="s3"?store.endpoint.trim()&&store.bucket.trim()&&store.key.trim()&&token:
    kind==="cloud"?cloudInfo.keys.every(([k])=>cloud.keys[k]?.trim()):
    isDb?db.host.trim()&&db.database.trim()&&db.user.trim():
    url.trim()&&(!["header","query"].includes(authMode)||authName.trim())&&(authMode!=="basic"||login.trim()));
  async function save(){
    setBusy(true);setError("");
    try{
      const secret=authMode==="none"?"":authMode==="basic"?login+":"+token:token;
      const auth={mode:authMode==="none"?"":authMode,name:authName.trim()};
      const body=kind==="smtp"?{name,kind,token,host:mail.host,port:mail.port?Number(mail.port):undefined,user:mail.user,from:mail.from,tls:mail.tls}:
        kind==="s3"?{name,kind,token,endpoint:store.endpoint,bucket:store.bucket,region:store.region,user:store.key}:
        kind==="cloud"?{name,kind,provider:cloud.provider,region:cloud.region.trim()||cloudInfo.region,keys:cloud.keys,code:cloud.code}:
        isDb?{name,kind,token,host:db.host,port:db.port?Number(db.port):undefined,database:db.database,user:db.user}:{name,kind,url,token:secret,auth};
      const data=await request<{id:string;total:number;auth?:{mode:string;name:string}}>("services","POST",body);
      toast.success(`« ${name} » connecté · ${data.total} opération${data.total>1?"s":""} trouvée${data.total>1?"s":""}`+(authMode==="auto"&&data.auth?.mode?` · identification : ${AUTH_LABEL[data.auth.mode]??data.auth.mode}`:""));
      saved(data.id);
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setBusy(false);}
  }
  return <Card>
    <form onSubmit={e=>{e.preventDefault();void save();}}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Logo id={pick.provider??(pick.title==="MariaDB"?"mariadb":pick.kind)}/>{pick.title}</CardTitle>
        <CardDescription>School Agent lit la liste des opérations du service. Ensuite, chaque opération devient une carte utilisable dans vos projets : les lectures s’exécutent directement, les écritures attendent une validation (ou passent par l’automatisation bornée).</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="svc-name">Nom</FieldLabel>
            <Input id="svc-name" value={name} onChange={e=>setName(e.target.value)} maxLength={120} required placeholder="Ex. Boutique, CRM, Stocks" />
          </Field>
          {kind==="smtp" ? <>
          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <Field>
              <FieldLabel htmlFor="svc-smtp-host">Serveur d’envoi</FieldLabel>
              <Input id="svc-smtp-host" value={mail.host} onChange={e=>setMail({...mail,host:e.target.value})} required placeholder="Ex. ssl0.ovh.net, smtp.gmail.com" />
            </Field>
            <Field>
              <FieldLabel htmlFor="svc-smtp-port">Port</FieldLabel>
              <Input id="svc-smtp-port" inputMode="numeric" value={mail.port} onChange={e=>setMail({...mail,port:e.target.value.replace(/\D/g,"")})} placeholder={mail.tls==="tls"?"465":"587"} />
            </Field>
          </div>
          <Field>
            <FieldLabel>Sécurité</FieldLabel>
            <Select value={mail.tls} onValueChange={v=>setMail({...mail,tls:v})}>
              <SelectTrigger className="w-full" aria-label="Sécurité"><SelectValue/></SelectTrigger>
              <SelectContent>
                <SelectItem value="starttls">STARTTLS (port 587, le plus courant)</SelectItem>
                <SelectItem value="tls">TLS direct (port 465)</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-smtp-from">Expéditeur</FieldLabel>
            <Input id="svc-smtp-from" value={mail.from} onChange={e=>setMail({...mail,from:e.target.value})} required placeholder="Ex. Boutique <ventes@exemple.fr>" />
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-smtp-user">Identifiant</FieldLabel>
            <Input id="svc-smtp-user" autoComplete="off" value={mail.user} onChange={e=>setMail({...mail,user:e.target.value})} placeholder="Souvent l’adresse email elle-même" />
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-smtp-pass">Mot de passe</FieldLabel>
            <Input id="svc-smtp-pass" type="password" autoComplete="new-password" value={token} onChange={e=>setToken(e.target.value)} />
            <FieldDescription>Chiffré sur le serveur. Donne la carte « Envoyer un email », qui attend une validation avant chaque envoi.</FieldDescription>
          </Field>
          </> : kind==="cloud" ? <>
          <div className="grid gap-3">
            <Field>
              <FieldLabel htmlFor="svc-cloud-region">Région</FieldLabel>
              <Input id="svc-cloud-region" value={cloud.region} onChange={e=>setCloud({...cloud,region:e.target.value})} placeholder={cloudInfo.region} />
              <FieldDescription>{cloudInfo.regionHelp}</FieldDescription>
            </Field>
          </div>
          {cloudInfo.keys.map(([k,l],i)=><Field key={cloud.provider+k}>
            <FieldLabel htmlFor={"svc-cloud-"+k}>{l}</FieldLabel>
            <Input id={"svc-cloud-"+k} type={k.includes("secret")?"password":"text"} autoComplete="off" value={cloud.keys[k]??""} onChange={e=>setCloud({...cloud,keys:{...cloud.keys,[k]:e.target.value}})} required />
            {i===cloudInfo.keys.length-1 && <FieldDescription>{cloudInfo.help} Chiffrées sur le serveur.</FieldDescription>}
          </Field>)}
          <Field>
            <FieldLabel htmlFor="svc-cloud-code">Infra souhaitée</FieldLabel>
            <Textarea id="svc-cloud-code" className="min-h-56 font-mono text-xs" spellCheck={false} value={cloud.code} onChange={e=>setCloud({...cloud,code:e.target.value})} />
            <FieldDescription>Ce que ce service doit créer, en code OpenTofu (l’exemple crée un compartiment de fichiers). Chaque « variable » devient un champ de la carte « Prévoir les changements d’infra ». Rien n’est créé tant que vous n’avez pas validé « Appliquer les changements prévus ».</FieldDescription>
          </Field>
          </> : kind==="s3" ? <>
          <Field>
            <FieldLabel htmlFor="svc-s3-endpoint">Adresse du stockage</FieldLabel>
            <Input id="svc-s3-endpoint" type="url" value={store.endpoint} onChange={e=>setStore({...store,endpoint:e.target.value})} required placeholder="Ex. https://s3.gra.io.cloud.ovh.net" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="svc-s3-bucket">Compartiment</FieldLabel>
              <Input id="svc-s3-bucket" value={store.bucket} onChange={e=>setStore({...store,bucket:e.target.value})} required placeholder="Ex. factures" />
            </Field>
            <Field>
              <FieldLabel htmlFor="svc-s3-region">Région</FieldLabel>
              <Input id="svc-s3-region" value={store.region} onChange={e=>setStore({...store,region:e.target.value})} placeholder="Ex. gra, fr-par" />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="svc-s3-key">Clé d’accès</FieldLabel>
            <Input id="svc-s3-key" autoComplete="off" value={store.key} onChange={e=>setStore({...store,key:e.target.value})} required />
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-s3-secret">Clé secrète</FieldLabel>
            <Input id="svc-s3-secret" type="password" autoComplete="new-password" value={token} onChange={e=>setToken(e.target.value)} required />
            <FieldDescription>Chiffrée sur le serveur. Donne les cartes lister, lire, déposer et supprimer un fichier ; déposer et supprimer attendent une validation.</FieldDescription>
          </Field>
          </> : isDb ? <>
          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <Field>
              <FieldLabel htmlFor="svc-host">Adresse du serveur</FieldLabel>
              <Input id="svc-host" value={db.host} onChange={e=>setDb({...db,host:e.target.value})} required placeholder="db.exemple.fr" />
            </Field>
            <Field>
              <FieldLabel htmlFor="svc-port">Port</FieldLabel>
              <Input id="svc-port" inputMode="numeric" value={db.port} onChange={e=>setDb({...db,port:e.target.value.replace(/\D/g,"")})} placeholder={kind==="postgres"?"5432":"3306"} />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="svc-db">Nom de la base</FieldLabel>
            <Input id="svc-db" value={db.database} onChange={e=>setDb({...db,database:e.target.value})} required placeholder="Ex. boutique" />
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-user">Utilisateur</FieldLabel>
            <Input id="svc-user" autoComplete="off" value={db.user} onChange={e=>setDb({...db,user:e.target.value})} required />
          </Field>
          <Field>
            <FieldLabel htmlFor="svc-pass">Mot de passe</FieldLabel>
            <Input id="svc-pass" type="password" autoComplete="new-password" value={token} onChange={e=>setToken(e.target.value)} />
            <FieldDescription>Chiffré sur le serveur, jamais réaffiché. Chaque table donne des cartes : lire, ajouter, modifier, supprimer. Les trois derniers attendent une validation.</FieldDescription>
          </Field>
          </> : <>
          <Field>
            <FieldLabel htmlFor="svc-url">{kind==="mcp"?"Adresse du serveur MCP":"Adresse du document OpenAPI"}</FieldLabel>
            <Input id="svc-url" type="url" value={url} onChange={e=>setUrl(e.target.value)} required placeholder={kind==="mcp"?"https://exemple.com/mcp":"https://api.exemple.com/openapi.json"} />
            <FieldDescription>{kind==="mcp"?"Serveur MCP en HTTP (Streamable HTTP).":"Les appels partiront de l’adresse indiquée dans « servers » du document, sinon de son domaine."}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>Identification</FieldLabel>
            <Select value={authMode} onValueChange={setAuthMode}>
              <SelectTrigger className="w-full" aria-label="Identification"><SelectValue/></SelectTrigger>
              <SelectContent>
                {kind==="openapi" && <SelectItem value="auto">Automatique (lue dans le document)</SelectItem>}
                <SelectItem value="bearer">Jeton d’accès</SelectItem>
                <SelectItem value="header">Clé dans un en-tête nommé</SelectItem>
                <SelectItem value="query">Clé dans l’adresse</SelectItem>
                <SelectItem value="basic">Identifiant et mot de passe</SelectItem>
                <SelectItem value="none">Aucune (service public)</SelectItem>
              </SelectContent>
            </Select>
            <FieldDescription>{AUTH_HELP[authMode]}</FieldDescription>
          </Field>
          {(authMode==="header"||authMode==="query") && <Field>
            <FieldLabel htmlFor="svc-auth-name">{authMode==="header"?"Nom de l’en-tête":"Nom du paramètre"}</FieldLabel>
            <Input id="svc-auth-name" value={authName} onChange={e=>setAuthName(e.target.value)} required placeholder={authMode==="header"?"Ex. X-API-Key":"Ex. api_key"} />
          </Field>}
          {authMode==="basic" && <Field>
            <FieldLabel htmlFor="svc-login">Identifiant</FieldLabel>
            <Input id="svc-login" autoComplete="off" value={login} onChange={e=>setLogin(e.target.value)} required />
          </Field>}
          {authMode!=="none" && <Field>
            <FieldLabel htmlFor="svc-token">{authMode==="basic"?"Mot de passe":authMode==="auto"?"Clé (facultative)":"Clé"}</FieldLabel>
            <Input id="svc-token" type="password" autoComplete="new-password" value={token} onChange={e=>setToken(e.target.value)} />
            <FieldDescription>Chiffrée sur le serveur, jamais réaffichée.</FieldDescription>
          </Field>}
          </>}
          {error && <FieldError>{error}</FieldError>}
        </FieldGroup>
      </CardContent>
      <CardFooter className="mt-6 justify-end gap-2">
        <Button type="button" variant="outline" onClick={close}>Retour aux services</Button>
        <Button disabled={busy||!ready}><PlugIcon/>{busy?"Connexion…":"Connecter"}</Button>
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
    if(ok){setSelected(ok);toast.success("Application connectée · ses cartes sont prêtes");}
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
    try{await request("services/"+current.id+"/refresh","POST");toast.success("Opérations mises à jour");reload();}
    catch(e){toast.error(e instanceof Error?e.message:String(e));}
  }
  async function remove(){
    if(!current||!confirm("Supprimer « "+current.name+" » et le retirer de tous ses projets ?"))return;
    try{await request("environments/"+current.id,"DELETE");setSelected("");reload();}catch(e){setError(String(e));}
  }
  const visible=items.filter(i=>(!type||i.kind===type)&&JSON.stringify(i).toLowerCase().includes(query.trim().toLowerCase()));
  const byId=new Map(items.map(item=>[item.id,item]));
  const openConnect=()=>{setEdit(undefined);setPick(null);setConnecting(true);};
  const choose=(p:Pick)=>{setEdit(undefined);setPick(p);setConnecting(true);};
  const openImport=(file:boolean)=>{setConnecting(false);setLocal(file);setEdit(null);};
  return <AppShell user={user} section="services" title="Services" onLogout={onLogout} actions={<>
    {projectId && <Button variant="ghost" asChild><a href={"#/p/"+projectId}><ArrowLeftIcon/>{project?.name??"Retour au projet"}</a></Button>}
    {!!sources?.length && <Button onClick={openConnect}><PlusIcon/> Connecter un service</Button>}
  </>}>
    <p className="max-w-2xl text-sm text-muted-foreground">Les services sont ce que vos projets utilisent : une base de données (PostgreSQL, MySQL, MariaDB), un envoi d’emails, un stockage de fichiers, une infra cloud (OVHcloud, AWS, Scaleway), une application en ligne (boutique, CRM…) ou un serveur MCP. Ajoutez-en un, cochez les projets qui l’utilisent, puis glissez ses cartes dans le projet. Pour qu’un assistant (Claude, ChatGPT) pilote School Agent, voyez <a className="underline" href="#/connectors">Connecteurs</a>.</p>
    {error && <Alert variant="destructive"><AlertDescription className="flex items-center gap-3">{error}<Button size="sm" variant="outline" onClick={reload}>Réessayer</Button></AlertDescription></Alert>}
    <div className={cn("grid items-start gap-6",!!sources?.length && "lg:grid-cols-[260px_minmax(0,1fr)]")}>
      {!!sources?.length && <Card className="gap-2 py-3">
        <CardHeader className="px-3"><CardDescription>Services · {sources?.length??"…"}</CardDescription></CardHeader>
        <CardContent className="grid gap-1 px-2">
          {!sources && <Skeleton className="h-16"/>}
          {sources?.map(s=>{
            const on=s.id===current?.id && edit===undefined && !connecting;
            return <button key={s.id} aria-pressed={on} onClick={()=>{setSelected(s.id);setEdit(undefined);setConnecting(false);}}
              className={cn("grid gap-0.5 rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-accent",on&&"bg-accent")}>
              <span className="font-medium">{s.name}</span>
              <span className="text-xs text-muted-foreground">{label(s.kind)} · {s.total} opération{s.total>1?"s":""} {s.error?"· Indisponible":s.url||s.managed?"· Connecté":"· Description seule"}</span>
            </button>;
          })}
          <div className="mt-2 grid gap-1 border-t px-1 pt-3">
            <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" onClick={()=>openImport(false)}><BracesIcon/> Importer une description</Button>
            <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" onClick={()=>openImport(true)}><FileSpreadsheetIcon/> Champs d’un fichier local</Button>
          </div>
        </CardContent>
      </Card>}
      <div className="min-w-0">
        {connecting && pick ? <ConnectForm key={pick.title} pick={pick} close={()=>setPick(null)} saved={id=>{setSelected(id);setConnecting(false);setPick(null);reload();}}/> :
        edit!==undefined ? <ImportForm local={local&&!edit} key={edit?.id??(local?"file":"api")} source={edit??undefined} close={()=>setEdit(undefined)} saved={id=>{setSelected(id);setEdit(undefined);reload();}}/> :
        !sources ? <Skeleton className="h-64"/> : connecting || !current ? <div className="grid gap-6">
          <ServiceTiles onPick={choose}/>
          <p className="text-sm text-muted-foreground">Sans connexion : <button type="button" className="underline" onClick={()=>openImport(false)}>importer une description</button> ou <button type="button" className="underline" onClick={()=>openImport(true)}>les champs d’un fichier local</button>, pour préparer un projet avant d’avoir l’accès.</p>
        </div> : <Card>
          <CardHeader>
            <CardTitle>{current.name}</CardTitle>
            <CardDescription className="grid gap-1">
              <span>{current.url||current.managed?"Connecté":"Description seule (pas d’appel possible)"} · mis à jour {current.syncedAt ? new Date(current.syncedAt).toLocaleString("fr-FR"):"jamais"}</span>
              {current.url && <span className="flex flex-wrap items-center gap-2 break-all"><code className="text-xs">{current.url}</code>{current.hasKey && <Badge variant="outline"><KeyRoundIcon/> Clé enregistrée{current.auth?.mode&&AUTH_LABEL[current.auth.mode]?" · "+AUTH_LABEL[current.auth.mode]:""}</Badge>}</span>}
            </CardDescription>
            <CardAction><Badge variant="secondary">{label(current.kind)} · v{current.revision}</Badge></CardAction>
          </CardHeader>
          <CardContent className="grid gap-4">
            {current.error && <Alert><AlertDescription>{current.error} Les données affichées peuvent être anciennes.</AlertDescription></Alert>}
            {current.kind==="cloud" && current.owned && <InfraCode id={current.id} saved={reload}/>}
            <Collapsible defaultOpen={!!projectId||!current.projects.length} className="rounded-lg border p-3">
              <CollapsibleTrigger className="text-sm font-medium">Projets qui utilisent ce service · {current.projects.length}</CollapsibleTrigger>
              <CollapsibleContent className="grid gap-2 pt-3">
                {!projects.length && <p className="text-sm text-muted-foreground">Créez d’abord un projet pour y utiliser ce service.</p>}
                {projects.map(p=><Label key={p.id} className="font-normal">
                  <Checkbox disabled={p.role==="reader" || (!current.owned && !current.projects.includes(p.id))} checked={current.projects.includes(p.id)} onCheckedChange={v=>toggle(p.id,v===true)}/>{p.name}
                </Label>)}
              </CollapsibleContent>
            </Collapsible>
            <div className="flex flex-wrap gap-2">
              <Input type="search" className="min-w-48 flex-1" value={query} aria-label="Rechercher une opération" placeholder="Rechercher une opération ou un champ" onChange={e=>setQuery(e.target.value)}/>
              <Select value={type||ALL} onValueChange={v=>setType(v===ALL?"":v)}>
                <SelectTrigger className="w-44" aria-label="Type"><SelectValue/></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Tous les types</SelectItem>
                  {[...new Set(items.map(i=>i.kind))].map(k=><SelectItem key={k} value={k}>{label(k)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">{visible.length} élément{visible.length===1?"":"s"}</p>
            <div className="divide-y rounded-lg border">
              {visible.slice(0,limit).map(i=><Collapsible key={i.id} className="px-3 py-2 text-sm">
                <CollapsibleTrigger className="flex w-full items-center gap-3 text-left">
                  <Badge variant="outline" className="w-24 justify-center">{label(i.kind)}</Badge>
                  {i.kind==="action" && <span className="card-icon" style={{background:operationIcon(i.id,i.access).color}}><Icon name={operationIcon(i.id,i.access).icon} size={12} color="#fff"/></span>}
                  <span className="font-medium">{i.name}</span>
                  {i.kind==="action" && (i.access==="read"
                    ? <Badge variant="secondary" className="ml-auto">Lecture</Badge>
                    : <Badge variant="outline" className="ml-auto border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-300">Écriture · validation</Badge>)}
                  {i.state && <span className="text-blue-600 dark:text-blue-400">{i.state}</span>}
                </CollapsibleTrigger>
                <CollapsibleContent className="grid gap-1 pt-2 pl-27 text-muted-foreground">
                  {i.description && <p>{i.description}</p>}
                  <p className="text-xs">{i.id}</p>
                  {!!i.fields?.length && <p>Champs · {i.fields.join(", ")}</p>}
                  {!!i.related?.length && <p>Relations · {i.related.map(id=>byId.get(id)?.name??id).join(", ")}</p>}
                </CollapsibleContent>
              </Collapsible>)}
            </div>
            {visible.length>limit && <Button variant="outline" onClick={()=>setLimit(n=>n+50)}>Afficher la suite</Button>}
          </CardContent>
          {current.owned && !current.managed && <CardFooter className="gap-2">
            {current.url ? <Button variant="outline" onClick={resync}><RefreshCwIcon/> Relire les opérations</Button>
              : <Button variant="outline" onClick={()=>setEdit(current)}>Mettre à jour</Button>}
            <Button variant="ghost" className="text-destructive" onClick={remove}>Supprimer</Button>
          </CardFooter>}
        </Card>}
      </div>
    </div>
  </AppShell>;
}
