// Modes d'identification des services : lu dans le document, en-tête nommé, paramètre
// d'adresse, identifiant et mot de passe. Exécuter depuis la racine.
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import {signup} from "./session.mjs";

const addr="127.0.0.1:38096";
const base="http://"+addr+"/api";
const apiPort=38097;
const key="cle-"+crypto.randomUUID();
const seen=[];
const doc=security=>({openapi:"3.0.3",components:{securitySchemes:security?{k:security}:{}},security:security?[{k:[]}]:undefined,
  paths:{"/ping":{get:{operationId:"ping"}}}});
const docs={
  "/header.json":doc({type:"apiKey",in:"header",name:"X-Cle"}),
  "/query.json":doc({type:"apiKey",in:"query",name:"cle"}),
  "/basic.json":doc({type:"http",scheme:"basic"}),
  "/plain.json":doc(null),
};
const api=createServer((req,res)=>{
  const url=new URL(req.url,"http://x");
  seen.push({path:url.pathname,query:url.searchParams.get("cle"),header:req.headers["x-cle"],auth:req.headers.authorization});
  if(docs[url.pathname]) return res.end(JSON.stringify(docs[url.pathname]));
  res.end("{}");
});
async function wait(check){
  for(let i=0;i<200;i++){ if(await check()) return; await sleep(100); }
  throw Error("Délai dépassé");
}
let server;
try{
  api.listen(apiPort,"127.0.0.1");
  server=spawn("target/debug/school-agent-server",[],{stdio:"inherit",env:{...process.env,SCHOOL_AGENT_ADDR:addr,
    TEMPORAL_ADDRESS:process.env.TEMPORAL_ADDRESS??"127.0.0.1:37233",
    DATABASE_URL:process.env.DATABASE_URL??"postgres://school_agent:school_agent@127.0.0.1:35432/school_agent",
    SCHOOL_AGENT_ALLOW_PRIVATE_SERVICES:"1",SCHOOL_AGENT_SECRET_KEY:"0123456789abcdef0123456789abcdef-test"}});
  const session=await signup(base);
  await wait(()=>session.request(base+"/engine").then(r=>r.json()).then(v=>v.ready).catch(()=>false));
  const post=(path,obj)=>session.request(base+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(obj)});
  const connect=async(path,auth,token=key)=>{
    seen.length=0;
    const r=await post("/services",{name:path,kind:"openapi",url:`http://127.0.0.1:${apiPort}${path}`,token,auth});
    assert.equal(r.status,200,await r.clone().text());
    return {res:await r.json(),request:seen[0]};
  };
  let c=await connect("/header.json",{mode:"auto"});
  assert.deepEqual(c.res.auth,{mode:"header",name:"X-Cle"});
  c=await connect("/query.json",{mode:"auto"});
  assert.deepEqual(c.res.auth,{mode:"query",name:"cle"});
  c=await connect("/basic.json",{mode:"auto"});
  assert.equal(c.res.auth.mode,"basic");
  c=await connect("/plain.json",{mode:"header",name:"X-Cle"});
  assert.equal(c.request.header,key);
  assert.equal(c.request.auth,undefined);
  c=await connect("/plain.json",{mode:"query",name:"cle"});
  assert.equal(c.request.query,key);
  c=await connect("/plain.json",{mode:"basic"},"moi:secret");
  assert.equal(c.request.auth,"Basic "+Buffer.from("moi:secret").toString("base64"));
  c=await connect("/plain.json",{mode:""});
  assert.equal(c.request.auth,"Bearer "+key);
  const bad=await post("/services",{name:"x",kind:"openapi",url:`http://127.0.0.1:${apiPort}/plain.json`,token:key,auth:{mode:"header",name:"Host"}});
  assert.equal(bad.status,400);
  const list=await (await session.request(base+"/environments")).json();
  assert.ok(!JSON.stringify(list).includes(key));
  console.log("identification ok");
}finally{
  server?.kill();
  api.close();
  setTimeout(()=>process.exit(),200);
}
