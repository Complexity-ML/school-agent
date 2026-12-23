// Infra cloud (OpenTofu) : prévoir, appliquer après validation, voir, supprimer.
// Exécuter depuis la racine, avec tofu installé. Le code n'utilise que terraform_data : aucun compte cloud requis.
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import * as Y from "yjs";
import {WebsocketProvider} from "y-websocket";
import {signup} from "./session.mjs";

const addr="127.0.0.1:38101";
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
      await wait(()=>["ok","error"].includes(runs.get(r.runId)?.status),1200);
      if(runs.get(r.runId).status!=="ok") return {erreur:live.get("card:"+key)};
      return live.get("card:"+key).sample;
    };
  }

  const code=`variable "nom" {
  type = string
}
resource "terraform_data" "serveur" {
  input = var.nom
}
output "nom" {
  value = terraform_data.serveur.output
}`;
  const refused=await post("/services",{name:"Mauvais",kind:"cloud",provider:"ovh",region:"ovh-eu",keys:{application_key:"a",application_secret:"b",consumer_key:"c"},code:'resource "terraform_data" "x" {\n  provisioner "local-exec" {\n    command = "id"\n  }\n}'});
  assert.equal(refused.status,400);
  const infra=await setup("Infra",{name:"OVH",kind:"cloud",provider:"ovh",region:"ovh-eu",keys:{application_key:"a",application_secret:"b",consumer_key:"c"},code});
  const plan=await infra("Prévoir les changements",{nom:"web-1",autre:"ignoré"});
  assert.equal(plan.a_creer,1,JSON.stringify(plan));
  assert.match(plan.detail,/OpenTofu/);
  const done=await infra("Appliquer",{plan:plan.plan});
  assert.equal(done.applique,true,JSON.stringify(done));
  assert.equal(done.sorties.nom,"web-1");
  const again=await infra("Appliquer",{plan:plan.plan});
  assert.match(JSON.stringify(again.erreur),/déjà appliqué/);
  const seen=await infra("Voir l",{});
  assert.equal(seen.total,1,JSON.stringify(seen));
  const same=await infra("Prévoir les changements",{nom:"web-1"});
  assert.equal(same.aucun_changement,true,JSON.stringify(same));
  const gone=await infra("Prévoir la suppression",{nom:"web-1"});
  assert.equal(gone.a_supprimer,1,JSON.stringify(gone));
  await infra("Appliquer",{plan:gone.plan});
  assert.equal((await infra("Voir l",{})).total,0);
  console.log("OK · infra cloud");
}finally{
  providers.forEach(p=>p.destroy());
  server?.kill();
}
process.exit(0);
