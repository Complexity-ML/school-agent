// Services connectés depuis l'interface : découverte OpenAPI, clé chiffrée, lecture directe,
// écriture soumise à validation humaine. Exécuter depuis la racine (bases de test dédiées).
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import * as Y from "yjs";
import {WebsocketProvider} from "y-websocket";
import {signup} from "./session.mjs";

const addr="127.0.0.1:38091";
const base="http://"+addr+"/api";
const apiPort=38092;
const secret="cle-de-test-"+crypto.randomUUID();
const received=[];
const spec={openapi:"3.0.3",servers:[{url:"/v1"}],paths:{
  "/items/{id}":{get:{operationId:"lireArticle",parameters:[{name:"id",in:"path"}]}},
  "/items":{post:{operationId:"creerArticle",requestBody:{content:{"application/json":{schema:{properties:{name:{type:"string"}}}}}}}},
}};
const api=createServer(async (req,res)=>{
  let body="";
  for await (const c of req) body+=c;
  received.push({method:req.method,url:req.url,auth:req.headers.authorization,body});
  if(req.url==="/openapi.json") return res.end(JSON.stringify(spec));
  if(req.headers.authorization!=="Bearer "+secret){res.statusCode=401;return res.end("{}");}
  if(req.method==="GET" && req.url==="/v1/items/42") return res.end(JSON.stringify({id:42,name:"Lampe"}));
  if(req.method==="POST" && req.url==="/v1/items"){res.statusCode=201;return res.end(JSON.stringify({created:JSON.parse(body)}));}
  res.statusCode=404;res.end("{}");
});
async function wait(check){
  for(let i=0;i<200;i++){ if(await check()) return; await sleep(100); }
  throw Error("Délai dépassé");
}
let server,provider;
try{
  api.listen(apiPort,"127.0.0.1");
  server=spawn("target/debug/school-agent-server",[],{stdio:"inherit",env:{...process.env,SCHOOL_AGENT_ADDR:addr,
    TEMPORAL_ADDRESS:process.env.TEMPORAL_ADDRESS??"127.0.0.1:37233",
    DATABASE_URL:process.env.DATABASE_URL??"postgres://school_agent:school_agent@127.0.0.1:35432/school_agent",
    SCHOOL_AGENT_ALLOW_PRIVATE_SERVICES:"1",SCHOOL_AGENT_SECRET_KEY:"0123456789abcdef0123456789abcdef-test"}});
  const session=await signup(base);
  await wait(()=>session.request(base+"/engine").then(r=>r.json()).then(v=>v.ready).catch(()=>false));
  const post=(path,obj,method="POST")=>session.request(base+path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(obj)});

  const bad=await post("/services",{name:"Interne",kind:"openapi",url:"http://169.254.169.254/openapi.json"});
  assert.equal(bad.status,400,"adresse interne refusée");
  const res=await post("/services",{name:"Boutique",kind:"openapi",url:`http://127.0.0.1:${apiPort}/openapi.json`,token:secret});
  assert.equal(res.status,200,await res.clone().text());
  const svc=await res.json();
  assert.equal(svc.total,2);
  const list=await (await session.request(base+"/environments")).json();
  const row=list.find(s=>s.id===svc.id);
  assert.equal(row.hasKey,true);
  assert.ok(!JSON.stringify(list).includes(secret),"la clé ne doit jamais revenir au navigateur");

  const {id}=await (await post("/projects",{name:"Test services"})).json();
  assert.ok((await post(`/projects/${id}/environments/${svc.id}`,{},"PUT")).ok);
  const palette=await (await session.request(base+`/projects/${id}/palette`)).json();
  const ops=palette.sources[0].cards;
  const read=ops.find(c=>c.label==="lireArticle"), write=ops.find(c=>c.label==="creerArticle");
  assert.equal(read.kind,"source_action");
  assert.equal(write.kind,"source_write");

  const doc=new Y.Doc();
  provider=new WebsocketProvider("ws://"+addr+"/ws",id,doc,session.options);
  await wait(()=>provider.synced);
  const cards=doc.getMap("cards"),wires=doc.getMap("wires"),live=doc.getMap("live"),runs=doc.getMap("runs");
  doc.transact(()=>{
    cards.set("t",{id:"t",kind:"manual",label:"Départ",x:0,y:0,config:{}});
    cards.set("r",{id:"r",kind:"source_action",label:"Lire",x:200,y:0,config:read.config});
    cards.set("w",{id:"w",kind:"source_write",label:"Créer",x:400,y:0,config:write.config});
    wires.set("tr",{id:"tr",source:"t",sourcePort:"out",target:"r",targetPort:"in"});
    wires.set("rw",{id:"rw",source:"r",sourcePort:"out",target:"w",targetPort:"in"});
  });
  await sleep(300);
  const run=await (await post(`/projects/${id}/runs`,{trigger:"t",payload:{id:42}})).json();
  assert.ok(run.runId,JSON.stringify(run));
  await wait(()=>live.get("card:w")?.status==="waiting" || runs.get(run.runId)?.status==="error");
  assert.equal(live.get("card:r").status,"ok",JSON.stringify(live.get("card:r")));
  assert.equal(received.filter(r=>r.method==="POST").length,0,"aucune écriture avant validation");
  assert.ok((await post(`/projects/${id}/runs/${run.runId}/decision`,{cardId:"w",approved:true})).ok);
  await wait(()=>runs.get(run.runId)?.status==="ok" || runs.get(run.runId)?.status==="error");
  assert.equal(runs.get(run.runId).status,"ok",JSON.stringify(runs.get(run.runId)));
  const created=received.find(r=>r.method==="POST");
  assert.equal(created.auth,"Bearer "+secret);
  assert.deepEqual(JSON.parse(created.body),{name:"Lampe"});
  console.log("services ok");
  process.exitCode=0;
}finally{
  provider?.destroy();
  server?.kill();
  api.close();
  setTimeout(()=>process.exit(),200);
}
