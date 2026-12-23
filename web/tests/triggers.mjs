// Déclencheurs réels : appel entrant (adresse secrète) et horaire. Exécuter depuis la racine.
// PSQL : commande pour exécuter du SQL sur la base de School Agent (pour avancer l'horloge de l'horaire).
import {spawn,execSync} from "node:child_process";
import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import * as Y from "yjs";
import {WebsocketProvider} from "y-websocket";
import {signup} from "./session.mjs";

const addr="127.0.0.1:38098";
const base="http://"+addr+"/api";
const psql=process.env.PSQL??"docker exec -i school-agent-postgres-1 psql -U school_agent -d school_agent -tA";
async function wait(check,n=300){
  for(let i=0;i<n;i++){ if(await check()) return; await sleep(100); }
  throw Error("Délai dépassé");
}
let server,provider;
try{
  server=spawn("target/debug/school-agent-server",[],{stdio:"inherit",env:{...process.env,SCHOOL_AGENT_ADDR:addr,SCHOOL_AGENT_PUBLIC_URL:"http://"+addr,
    TEMPORAL_ADDRESS:process.env.TEMPORAL_ADDRESS??"127.0.0.1:37233",
    DATABASE_URL:process.env.DATABASE_URL??"postgres://school_agent:school_agent@127.0.0.1:35432/school_agent",
    SCHOOL_AGENT_SECRET_KEY:"0123456789abcdef0123456789abcdef-test"}});
  const session=await signup(base);
  await wait(()=>session.request(base+"/engine").then(r=>r.json()).then(v=>v.ready).catch(()=>false));
  const post=(path,obj)=>session.request(base+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(obj??{})});
  const {id}=await (await post("/projects",{name:"Déclencheurs"})).json();
  const doc=new Y.Doc();
  provider=new WebsocketProvider("ws://"+addr+"/ws",id,doc,session.options);
  await wait(()=>provider.synced);
  const cards=doc.getMap("cards"),wires=doc.getMap("wires"),live=doc.getMap("live"),runs=doc.getMap("runs");
  doc.transact(()=>{
    cards.set("hook",{id:"hook",kind:"webhook",label:"Appel",x:0,y:0,config:{}});
    cards.set("map",{id:"map",kind:"map_fields",label:"Champs",x:200,y:0,config:{mapping:"total = total"}});
    cards.set("clock",{id:"clock",kind:"schedule",label:"Horaire",x:0,y:200,config:{frequence:"minutes",minutes:1}});
    cards.set("wait",{id:"wait",kind:"wait",label:"Attente",x:200,y:200,config:{duration:"1s"}});
    wires.set("w1",{id:"w1",source:"hook",sourcePort:"out",target:"map",targetPort:"in"});
    wires.set("w2",{id:"w2",source:"clock",sourcePort:"out",target:"wait",targetPort:"in"});
  });

  await wait(async()=>(await (await session.request(base+"/projects/"+id+"/canvas")).json()).cards.length===4);
  // Appel entrant : pas d'adresse au départ, puis une adresse secrète qui lance le flux.
  assert.equal((await (await session.request(base+`/projects/${id}/hooks/hook`)).json()).url,null);
  const {url}=await (await post(`/projects/${id}/hooks/hook`)).json();
  assert.match(url,/\/api\/hooks\/.{20,}/);
  const call=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({total:42,client:"Ada"})});
  assert.equal(call.status,202,await call.clone().text());
  const {runId}=await call.json();
  await wait(()=>["ok","error"].includes(runs.get(runId)?.status));
  assert.equal(runs.get(runId).status,"ok",JSON.stringify([runs.get(runId),live.get("card:hook"),live.get("card:map")]));
  assert.deepEqual(live.get("card:map").sample,{total:42});
  const {url:fresh}=await (await post(`/projects/${id}/hooks/hook`)).json();
  assert.notEqual(fresh,url);
  assert.equal((await fetch(url,{method:"POST"})).status,404,"l'ancienne adresse ne marche plus");
  assert.equal((await fetch(fresh,{method:"POST"})).status,202,"corps vide accepté");

  // Horaire : recopié à la sauvegarde, puis lancé quand le créneau est passé.
  await wait(()=>execSync(psql,{input:`SELECT cron FROM schedules WHERE project_id='${id}'`}).toString().trim()==="*/1 * * * *",100);
  execSync(psql,{input:`UPDATE schedules SET last_fire=now()-interval '3 minutes' WHERE project_id='${id}'`});
  await wait(()=>live.get("card:wait")?.status==="ok",400);
  assert.ok(live.get("card:clock")?.sample?.heure,"l'heure du créneau est transmise");
  doc.transact(()=>cards.delete("clock"));
  await wait(()=>execSync(psql,{input:`SELECT count(*) FROM schedules WHERE project_id='${id}'`}).toString().trim()==="0",100);
  console.log("déclencheurs ok");
}finally{
  provider?.destroy();
  server?.kill();
  setTimeout(()=>process.exit(),200);
}
