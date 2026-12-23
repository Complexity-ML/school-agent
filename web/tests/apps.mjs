// Connexion en un clic (Slack, GitHub, Gmail, Notion) : parcours OAuth complet et opérations,
// contre un faux fournisseur local (SCHOOL_AGENT_APPS_TEST_BASE) : aucun compte réel requis.
import http from "node:http";
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import * as Y from "yjs";
import {WebsocketProvider} from "y-websocket";
import {signup} from "./session.mjs";

const addr="127.0.0.1:38103";
const seen=[];
const fake=http.createServer(async(req,res)=>{
  let body="";for await(const c of req) body+=c;
  const u=new URL(req.url,"http://x");
  const auth=req.headers.authorization??"";
  seen.push({method:req.method,path:u.pathname,auth,body});
  const send=(obj,status=200)=>{res.writeHead(status,{"content-type":"application/json"});res.end(JSON.stringify(obj));};
  if(u.pathname.endsWith("/authorize")||u.pathname.endsWith("/o/oauth2/v2/auth")){
    const back=new URL(u.searchParams.get("redirect_uri"));
    back.searchParams.set("code","code-"+u.pathname.split("/")[1]);back.searchParams.set("state",u.searchParams.get("state"));
    res.writeHead(302,{location:back.toString()});return res.end();
  }
  const p=u.pathname;
  if(p==="/github.com/login/oauth/access_token"){ assert.match(body,/client_secret=gh-secret/); return send({access_token:"gh-tok"}); }
  if(p==="/oauth2.googleapis.com/token"){
    if(body.includes("grant_type=refresh_token")) return send({access_token:"g-tok2",expires_in:3600});
    return send({access_token:"g-tok1",refresh_token:"g-refresh",expires_in:1});
  }
  if(p==="/slack.com/api/oauth.v2.access") return send({ok:true,access_token:"sl-tok",team:{name:"Equipe"}});
  if(p==="/api.notion.com/v1/oauth/token"){ assert.ok(auth.startsWith("Basic ")); return send({access_token:"no-tok",workspace_name:"Espace"}); }
  if(p==="/api.github.com/user") return send({login:"compte-test"});
  if(p==="/api.github.com/repos/acme/site/issues"&&req.method==="POST"){ assert.equal(auth,"Bearer gh-tok"); return send({number:7,html_url:"https://github.com/acme/site/issues/7"},201); }
  if(p==="/api.github.com/repos/acme/site/issues") return send([{number:7,title:"Bug",state:"open",user:{login:"x"},html_url:"h"}]);
  if(p==="/gmail.googleapis.com/gmail/v1/users/me/profile") return send({emailAddress:"boite@exemple.fr"});
  if(p==="/gmail.googleapis.com/gmail/v1/users/me/messages"){ assert.equal(auth,"Bearer g-tok2"); return send({messages:[{id:"m1"}]}); }
  if(p==="/gmail.googleapis.com/gmail/v1/users/me/messages/m1") return send({id:"m1",snippet:"Bonjour",payload:{headers:[{name:"From",value:"a@b.fr"},{name:"Subject",value:"Commande"}]}});
  if(p==="/gmail.googleapis.com/gmail/v1/users/me/messages/send") return send({id:"s1"});
  if(p==="/slack.com/api/chat.postMessage"){ assert.equal(JSON.parse(body).channel,"general"); return send({ok:true,channel:"C1",ts:"1.2"}); }
  if(p==="/api.notion.com/v1/databases/abc123") return send({properties:{Nom:{type:"title"},Prix:{type:"number"}}});
  if(p==="/api.notion.com/v1/pages") return send({id:"pg1",url:"https://notion.so/pg1"});
  send({message:"inconnu "+p},404);
});
await new Promise(r=>fake.listen(38104,"127.0.0.1",r));
const base="http://"+addr+"/api";
async function wait(check,n=300){
  for(let i=0;i<n;i++){ if(await check()) return; await sleep(100); }
  throw Error("Délai dépassé");
}
let server;
const providers=[];
try{
  server=spawn("target/debug/school-agent-server",[],{stdio:"inherit",env:{...process.env,SCHOOL_AGENT_ADDR:addr,
    TEMPORAL_ADDRESS:process.env.TEMPORAL_ADDRESS??"127.0.0.1:37233",
    DATABASE_URL:process.env.DATABASE_URL??"postgres://school_agent:school_agent@127.0.0.1:35432/school_agent",
    SCHOOL_AGENT_ALLOW_PRIVATE_SERVICES:"1",SCHOOL_AGENT_APPS_TEST_BASE:"http://127.0.0.1:38104",SCHOOL_AGENT_PUBLIC_URL:"http://"+addr,
    SCHOOL_AGENT_GITHUB_CLIENT_ID:"gh-id",SCHOOL_AGENT_GITHUB_CLIENT_SECRET:"gh-secret",SCHOOL_AGENT_GOOGLE_CLIENT_ID:"g-id",SCHOOL_AGENT_GOOGLE_CLIENT_SECRET:"g-secret",
    SCHOOL_AGENT_SLACK_CLIENT_ID:"sl-id",SCHOOL_AGENT_SLACK_CLIENT_SECRET:"sl-secret",SCHOOL_AGENT_NOTION_CLIENT_ID:"no-id",SCHOOL_AGENT_NOTION_CLIENT_SECRET:"no-secret",SCHOOL_AGENT_SECRET_KEY:"0123456789abcdef0123456789abcdef-test"}});
  const session=await signup(base);
  await wait(()=>session.request(base+"/engine").then(r=>r.json()).then(v=>v.ready).catch(()=>false));
  const post=(path,obj,method="POST")=>session.request(base+path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(obj??{})});

  // Prépare un projet avec un service et une carte par opération, chacune derrière un départ manuel.
  async function setup(name,app){
    // Départ (connecté) → fournisseur → retour public → service créé.
    const go=await session.request(base+"/apps/"+app+"/start",{redirect:"manual"});
    assert.equal(go.status,303,await go.clone().text());
    const there=await fetch(go.headers.get("location"),{redirect:"manual"});
    const back=await fetch(there.headers.get("location"),{redirect:"manual"});
    const to=back.headers.get("location");
    assert.match(to,/^\/\?app_ok=/,to);
    const svc={id:new URL(to,"http://x").searchParams.get("app_ok")};
    const {id}=await (await post("/projects",{name})).json();
    assert.ok((await post(`/projects/${id}/environments/${svc.id}`,{},"PUT")).ok);
    const ops=(await (await session.request(base+`/projects/${id}/palette`)).json()).sources[0].cards;
    const doc=new Y.Doc();
    const provider=new WebsocketProvider("ws://"+addr+"/ws",id,doc,session.options);
    providers.push(provider);
    await wait(()=>provider.synced);
    const cards=doc.getMap("cards"),wires=doc.getMap("wires"),live=doc.getMap("live"),runs=doc.getMap("runs");
    doc.transact(()=>ops.forEach((c,i)=>{
      cards.set("t"+i,{id:"t"+i,kind:"manual",label:"Départ",x:0,y:i*100,config:{}});
      cards.set("c"+i,{id:"c"+i,kind:c.kind,label:c.label,x:200,y:i*100,config:c.config});
      wires.set("w"+i,{id:"w"+i,source:"t"+i,sourcePort:"out",target:"c"+i,targetPort:"in"});
    }));
    await wait(async()=>(await (await session.request(base+"/projects/"+id+"/canvas")).json()).cards.length===ops.length*2);
    return async(label,payload)=>{
      const i=ops.findIndex(c=>c.label.startsWith(label));
      assert.ok(i>=0,label+" absent de "+ops.map(c=>c.label));
      const key="c"+i;
      const r=await (await post(`/projects/${id}/runs`,{trigger:"t"+i,payload})).json();
      assert.ok(r.runId,JSON.stringify(r));
      if(ops[i].kind==="source_write"){
        await wait(()=>live.get("card:"+key)?.runId===r.runId && live.get("card:"+key)?.status==="waiting");
        assert.ok((await post(`/projects/${id}/runs/${r.runId}/decision`,{cardId:key,approved:true})).ok);
      }
      await wait(()=>["ok","error"].includes(runs.get(r.runId)?.status),1200);
      if(runs.get(r.runId).status!=="ok") return {erreur:live.get("card:"+key)};
      return live.get("card:"+key).sample;
    };
  }

  const apps=await (await session.request(base+"/apps")).json();
  assert.ok(apps.every(a=>a.ready),JSON.stringify(apps));
  const replay=await fetch("http://"+addr+"/auth/github/callback/service?code=x&state=faux",{redirect:"manual"});
  assert.match(replay.headers.get("location"),/app_error=/);

  const gh=await setup("GitHub","github");
  const issue=await gh("Créer un ticket",{depot:"acme/site",titre:"Bug",texte:"Détails"});
  assert.equal(issue.numero,7,JSON.stringify(issue));
  const list=await gh("Lister les tickets",{depot:"acme/site"});
  assert.equal((list.first??list[0]).numero,7,JSON.stringify(list));
  const services=await (await session.request(base+"/environments")).json();
  assert.ok(services.some(s=>s.name==="GitHub · compte-test"),JSON.stringify(services.map(s=>s.name)));

  const gm=await setup("Gmail","google");
  const found=await gm("Chercher des emails",{recherche:"commande"});
  assert.equal((found.first??found[0]).objet,"Commande",JSON.stringify(found));
  assert.ok(seen.some(r=>r.path==="/oauth2.googleapis.com/token"&&r.body.includes("refresh_token=g-refresh")),"jeton renouvelé");
  const sent=await gm("Envoyer un email Gmail",{a:"client@exemple.fr",objet:"Merci",message:"Bonjour"});
  assert.equal(sent.envoye,true);
  const raw=JSON.parse(seen.find(r=>r.path.endsWith("/messages/send")).body).raw;
  assert.match(Buffer.from(raw,"base64url").toString(),/To: client@exemple.fr/);

  const sl=await setup("Slack","slack");
  assert.equal((await sl("Envoyer un message Slack",{canal:"#general",message:"Nouvelle commande"})).envoye,true);

  const no=await setup("Notion","notion");
  const page=await no("Ajouter une page",{base:"abc-123",titre:"Commande 12",texte:"12,50 €"});
  assert.equal(page.id,"pg1");
  const created=JSON.parse(seen.find(r=>r.path==="/api.notion.com/v1/pages").body);
  assert.equal(created.properties.Nom.title[0].text.content,"Commande 12");
  console.log("OK · connexion en un clic (GitHub, Gmail, Slack, Notion)");
}finally{
  providers.forEach(p=>p.destroy());
  server?.kill();
  fake.close();
}
process.exit(0);
