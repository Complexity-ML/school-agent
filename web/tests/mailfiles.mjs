// Envoi d'emails (SMTP) et stockage de fichiers (S3) connectés comme services.
// Exécuter depuis la racine. SMTP de test : MAILPIT (SMTP 1025, API 8025). S3 de test : S3_ENDPOINT avec un compartiment « factures ».
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import * as Y from "yjs";
import {WebsocketProvider} from "y-websocket";
import {signup} from "./session.mjs";

const addr="127.0.0.1:38099";
const base="http://"+addr+"/api";
const mailpit=process.env.MAILPIT??"http://127.0.0.1:8025";
const s3=process.env.S3_ENDPOINT??"http://127.0.0.1:9000";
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
    SCHOOL_AGENT_ALLOW_PRIVATE_SERVICES:"1",SCHOOL_AGENT_SECRET_KEY:"0123456789abcdef0123456789abcdef-test"}});
  const session=await signup(base);
  await wait(()=>session.request(base+"/engine").then(r=>r.json()).then(v=>v.ready).catch(()=>false));
  const post=(path,obj,method="POST")=>session.request(base+path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(obj??{})});

  // Prépare un projet avec un service et une carte par opération, chacune derrière un départ manuel.
  async function setup(name,service){
    const res=await post("/services",service);
    assert.equal(res.status,200,name+" : "+await res.clone().text());
    const svc=await res.json();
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
      await wait(()=>["ok","error"].includes(runs.get(r.runId)?.status));
      assert.equal(runs.get(r.runId).status,"ok",label+" : "+JSON.stringify(live.get("card:"+key)));
      return live.get("card:"+key).sample;
    };
  }

  const before=(await (await fetch(mailpit+"/api/v1/messages")).json()).total;
  const mail=await setup("Emails",{name:"Envoi",kind:"smtp",host:"127.0.0.1",port:1025,tls:"none",user:"",token:"",from:"Boutique <ventes@exemple.fr>"});
  await mail("Envoyer un email",{a:"client@exemple.fr, autre@exemple.fr",objet:"Votre commande",message:"Merci pour votre commande.",ignoré:1});
  const box=await (await fetch(mailpit+"/api/v1/messages")).json();
  assert.equal(box.total,before+1);
  assert.equal(box.messages[0].Subject,"Votre commande");
  assert.equal(box.messages[0].To.length,2);
  assert.equal(box.messages[0].From.Address,"ventes@exemple.fr");
  console.log("OK · email");

  const files=await setup("Fichiers",{name:"Stockage",kind:"s3",endpoint:s3,bucket:"factures",region:"fr-par",user:"cle-acces",token:"cle-secrete"});
  await files("Déposer un fichier",{chemin:"2026/facture-1.txt",contenu:"Facture n°1 · 12,50 €"});
  const listed=await files("Lister les fichiers",{prefixe:"2026/"});
  const first=Array.isArray(listed)?listed[0]:listed?.first;
  assert.equal(first?.chemin,"2026/facture-1.txt",JSON.stringify(listed));
  const read=await files("Lire un fichier",{chemin:"2026/facture-1.txt"});
  assert.equal(read.contenu,"Facture n°1 · 12,50 €");
  await files("Supprimer un fichier",{chemin:"2026/facture-1.txt"});
  const empty=await files("Lister les fichiers",{prefixe:"2026/"});
  assert.equal(Array.isArray(empty)?empty.length:empty?.count,0,JSON.stringify(empty));
  console.log("OK · fichiers");
}finally{
  for(const p of providers) p.destroy();
  server?.kill();
  setTimeout(()=>process.exit(),200);
}
