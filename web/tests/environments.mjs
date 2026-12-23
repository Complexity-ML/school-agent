// Exécuter depuis la racine sur une base de test dédiée. Aucun workflow ni Temporal.
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:http";
import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";

import {signup} from "./session.mjs";
let session;
const address="127.0.0.1:38083";
const api="http://"+address+"/api";
const env=api+"/environments";
const origin="http://127.0.0.1:38084";
const token=crypto.randomUUID();
const unique=crypto.randomUUID();
let revision=1, child;
const operation={openapi:"3.1.0",paths:{"/jobs":{get:{operationId:"listJobs",responses:{"200":{content:{"application/json":{schema:{type:"array",items:{$ref:"#/components/schemas/Job"}}}}}}}}},components:{schemas:{Job:{properties:{label:{type:"string"}}}}}};
const hit=new Set();
const mock=createServer(async(req,res)=>{
  res.setHeader("content-type","application/json");
  const reply=body=>res.end(JSON.stringify(body));
  if(req.headers.authorization!=="Bearer "+token){res.writeHead(401);return res.end();}
  if(req.url==="/openapi"){
    if(revision===3){res.writeHead(503);return res.end();}
    return reply(revision===1 ? operation : {...operation,paths:{}});
  }
  if(req.url==="/manifest")return reply({capabilities:[{id:"device",kind:"sensor",name:"Température",state:"online",token}]});
  if(req.method!=="POST"){res.writeHead(405);return res.end();}
  let bytes="";for await(const chunk of req)bytes+=chunk;
  const {id,method}=JSON.parse(bytes);
  hit.add(method);
  if(id==null){res.writeHead(202);return res.end();}
  const results={
    initialize:{protocolVersion:"2025-11-25",capabilities:{tools:{},resources:{},prompts:{}},serverInfo:{name:"local-fixture",version:"1"}},
    "tools/list":{tools:[{name:"find_job",inputSchema:{type:"object",properties:{query:{type:"string"}}}}]},
    "resources/list":{resources:[{uri:"demo://inventory",name:"Inventaire"}]},
    "prompts/list":{prompts:[{name:"rapport"}]},
  };
  if(!results[method])return reply({jsonrpc:"2.0",id,error:{code:-32601,message:"Unknown method"}});
  reply({jsonrpc:"2.0",id,result:results[method]});
});
const sources=["openapi","manifest","mcp"].map(kind=>({id:unique+kind,name:unique+kind,kind,url:origin+"/"+kind,token}));
const read=async url=>{const r=await session.request(url);assert.ok(r.ok,String(r.status));return r.json()};
const write=(url,body,method="POST")=>session.request(url,{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
sources.push({id:"local",kind:"push",name:"Connecteur local",token});
async function stop(){
  if(!child || child.exitCode!==null || child.signalCode)return;
  const done=once(child,"exit");child.kill();await done;
}
async function start(){
  await stop();
  const options={...process.env,SCHOOL_AGENT_ADDR:address,DATABASE_URL:"postgres://school_agent:school_agent@127.0.0.1:35432/school_agent",SCHOOL_AGENT_SOURCES_JSON:JSON.stringify(sources)};
  delete options.TEMPORAL_ADDRESS;
  child=spawn("target/debug/school-agent-server",[],{stdio:"inherit",env:options});
  if(!session){
    session=await signup(api);
    process.env.SCHOOL_AGENT_ADMIN_EMAIL=session.email;
    return start();
  }
  let rows=[];
  for(let i=0;i<100;i++){
    await sleep(100);
    rows=(await read(env).catch(()=>[])).filter(e=>e.name.startsWith(unique));
    if(rows.length===3 && rows.every(e=>revision===1? !!e.syncedAt:e.kind!=="openapi" || (revision===2? e.revision===2:!!e.error)))break;
  }
  assert.equal(rows.length,3,JSON.stringify([...hit]));
  return Object.fromEntries(rows.map(e=>[e.kind,e]));
}
try{
  mock.listen(38084,"127.0.0.1");
  const first=await start();
  assert.equal(first.openapi.total,2);
  assert.equal(first.mcp.total,3,JSON.stringify([...hit]));
  assert.equal(first.manifest.total,1);
  assert.ok(!JSON.stringify(await read(env+"/"+first.manifest.id)).includes(token));
  assert.deepEqual((await read(env+"/"+first.openapi.id)).find(c=>c.kind==="action").related,["schema:Job"]);
  assert.ok(!hit.has("tools/call"));
  assert.equal((await write(env+"/"+first.mcp.id,{name:"override",document:operation},"PUT")).status,404);
  assert.equal((await write(env,{name:"bad",document:{capabilities:[{}]}})).status,400);
  const endpoint=api+"/sources/local";
  const manifest={capabilities:[{id:"x",name:"Source",kind:"resource",fields:["test"]}]};
  assert.equal((await write(endpoint,manifest,"PUT")).status,401);
  const pushed=await fetch(endpoint,{method:"PUT",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(manifest)});
  assert.equal(pushed.status,204);
  const pushedId=(await read(env)).find(e=>e.kind==="push").id;
  assert.deepEqual(await read(env+"/"+pushedId),manifest.capabilities);
  const local=await (await write(env,{name:"Import",document:operation})).json();
  const project=await (await write(api+"/projects",{name:"Registre local"})).json();
  const link=api+"/projects/"+project.id+"/environments/"+local.id;
  assert.equal((await write(link,null,"PUT")).status,204);
  assert.ok((await read(env)).find(e=>e.id===local.id).projects.includes(project.id));
  assert.equal((await write(link,null,"DELETE")).status,204);
  assert.equal((await write(env+"/"+local.id,null,"DELETE")).status,204);
  revision=2;
  const second=await start();
  assert.equal(second.openapi.id,first.openapi.id);
  assert.equal(second.openapi.revision,2);
  assert.equal(second.openapi.total,1);
  revision=3;
  const third=await start();
  assert.ok(third.openapi.error);
  assert.equal(third.openapi.revision,2);
  assert.equal(third.openapi.total,1);
  console.log("OK · découverte hors projet, MCP, OpenAPI, manifeste, liens, révisions et indisponibilité");
}finally{
  await stop();
  mock.close();
}
