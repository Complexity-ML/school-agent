// Exécuter depuis la racine avec une base et une instance Temporal de test dédiées.
// Flux de logique seul : départ manuel, champs, condition, validation humaine, zone abonnée.
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import * as Y from "yjs";
import {WebsocketProvider} from "y-websocket";

import {signup} from "./session.mjs";
const addr = "127.0.0.1:38081";
const base = "http://" + addr + "/api";
let server, provider, session;
async function wait(check){
  for(let i=0;i<150;i++){ if(await check()) return; await sleep(100); }
  throw Error("Délai dépassé");
}
const post=(path,obj)=>session.request(base+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(obj)});
const canvas=async()=>(await session.request(base+"/projects/"+id+"/canvas")).json();
let id;
try{
  server=spawn("target/debug/school-agent-server",[],{stdio:"inherit",env:{...process.env,SCHOOL_AGENT_ADDR:addr,
    TEMPORAL_ADDRESS:process.env.TEMPORAL_ADDRESS??"127.0.0.1:37233",
    DATABASE_URL:process.env.DATABASE_URL??"postgres://school_agent:school_agent@127.0.0.1:35432/school_agent"}});
  session=await signup(base);
  await wait(()=>session.request(base+"/engine").then(r=>r.json()).then(v=>v.ready).catch(()=>false));
  ({id}=await (await post("/projects",{name:"Test dynamique"})).json());
  assert.ok(id);
  const doc=new Y.Doc();
  provider=new WebsocketProvider("ws://"+addr+"/ws",id,doc,session.options);
  await wait(()=>provider.synced);
  const cards=doc.getMap("cards"),wires=doc.getMap("wires"),zones=doc.getMap("zones"),live=doc.getMap("live"),runs=doc.getMap("runs");
  const add=(id,kind,config={},zoneId)=>cards.set(id,{id,kind,label:id,x:0,y:0,zoneId,config});
  const link=(source,target,sourcePort="out")=>wires.set(source+target,{id:source+target,source,target,sourcePort,targetPort:"in"});
  doc.transact(()=>{
    zones.set("routing",{id:"routing",label:"Tri",x:0,y:0,width:900,height:300,color:"#EEE",listenTo:"order",entryCard:"map"});
    add("order","manual");
    add("map","map_fields",{mapping:"total = panier.total"},"routing");
    add("branch","condition",{rule:"input.total >= 50"},"routing");
    add("review","human_approval",{notice:"Commande {{event.commande}}"},"routing");
    link("map","branch");link("branch","review","yes");
  });
  await wait(async()=>(await canvas()).cards.length===4);
  const payload={commande:"A-42",panier:{total:85}};
  const submit=async()=>(await (await post("/projects/"+id+"/runs",{trigger:"order",payload})).json()).runId;

  let run=await submit();
  await wait(()=>live.get("card:review")?.status==="waiting");
  assert.equal(live.get("card:review").message,"Commande A-42");
  assert.ok((await post("/projects/"+id+"/runs/"+run+"/decision",{cardId:"review",approved:true})).ok);
  await wait(()=>runs.get(run)?.status==="ok");

  const configure=async patch=>{
    zones.set("routing",{...zones.get("routing"),...patch});
    await wait(async()=>{
      const zone=(await canvas()).zones.find(z=>z.id==="routing");
      return zone && Object.keys(patch).every(k=>zone[k]===patch[k]);
    });
  };
  const previous=live.get("card:review").runId;
  for(const settings of [{eventRule:"input.panier.total >= 100"},{eventRule:"",paused:true}]){
    await configure(settings);
    run=await submit();
    await wait(()=>runs.get(run)?.status==="ok");
    assert.equal(live.get("card:review").runId,previous);
  }
  await configure({paused:false});
  run=await submit();
  await wait(()=>live.get("card:review")?.runId===run && live.get("card:review")?.status==="waiting");
  assert.equal((await (await post("/projects/"+id+"/stop",{zoneId:"routing"})).json()).stopped,1);
  await wait(()=>runs.get(run)?.status==="stopped");

  // Une carte d'un type retiré bloque le lancement avec un message clair.
  add("old","email",{},undefined);link("order","old");
  await wait(async()=>(await canvas()).cards.length===5);
  const refused=await post("/projects/"+id+"/runs",{trigger:"order",payload});
  assert.equal(refused.status,400);
  assert.match((await refused.json()).error ?? "",/n'existe plus/);
  console.log("OK · champs, condition, validation, abonnement, seuil, pause, arrêt, carte retirée refusée");
} finally {
  provider?.destroy();
  provider?.doc.destroy();
  server?.kill();
}
