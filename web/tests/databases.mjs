// Bases de données connectées comme services : découverte des tables, lecture directe,
// écritures soumises à validation humaine. Exécuter depuis la racine.
// Bases attendues (voir les variables DB_*) avec une table
// produits(id clé auto, nom texte, prix décimal, « créé » date, stock entier) et une table journal(message).
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import * as Y from "yjs";
import {WebsocketProvider} from "y-websocket";
import {signup} from "./session.mjs";

const addr="127.0.0.1:38095";
const base="http://"+addr+"/api";
const password="mot de passe";
const targets=[
  {name:"Postgres",kind:"postgres",host:"127.0.0.1",port:Number(process.env.DB_PG_PORT??5432)},
  {name:"MariaDB",kind:"mysql",host:"127.0.0.1",port:Number(process.env.DB_MARIADB_PORT??3306)},
  {name:"MySQL",kind:"mysql",host:"127.0.0.1",port:Number(process.env.DB_MYSQL_PORT??3307)},
];
async function wait(check){
  for(let i=0;i<200;i++){ if(await check()) return; await sleep(100); }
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
  const post=(path,obj,method="POST")=>session.request(base+path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(obj)});

  const wrong=await post("/services",{name:"Mauvais",kind:"postgres",host:"127.0.0.1",port:targets[0].port,database:"boutique",user:"vendeur",token:"faux"});
  assert.equal(wrong.status,400);
  assert.match((await wrong.json()).error,/connexion à la base impossible/);

  for(const t of targets){
    const res=await post("/services",{name:t.name,kind:t.kind,host:t.host,port:t.port,database:"boutique",user:"vendeur",token:password});
    assert.equal(res.status,200,t.name+" : "+await res.clone().text());
    const svc=await res.json();
    const list=await (await session.request(base+"/environments")).json();
    assert.ok(!JSON.stringify(list).includes(password),"le mot de passe ne revient jamais au navigateur");

    const {id}=await (await post("/projects",{name:"Base "+t.name})).json();
    assert.ok((await post(`/projects/${id}/environments/${svc.id}`,{},"PUT")).ok);
    const palette=await (await session.request(base+`/projects/${id}/palette`)).json();
    const ops=palette.sources[0].cards;
    const op=label=>{const c=ops.find(c=>c.label===label); assert.ok(c,t.name+" : opération absente : "+label+" parmi "+ops.map(c=>c.label)); return c;};
    assert.equal(op("Lire produits").kind,"source_action");
    assert.equal(op("Requête SQL (lecture)").kind,"source_action");
    for(const w of ["Ajouter dans produits","Modifier produits","Supprimer dans produits"]) assert.equal(op(w).kind,"source_write");
    assert.ok(!ops.some(c=>c.label==="Modifier journal"),"pas de modification sans clé primaire");

    const doc=new Y.Doc();
    const provider=new WebsocketProvider("ws://"+addr+"/ws",id,doc,session.options);
    providers.push(provider);
    await wait(()=>provider.synced);
    const cards=doc.getMap("cards"),wires=doc.getMap("wires"),live=doc.getMap("live"),runs=doc.getMap("runs");
    const steps={add:"Ajouter dans produits",read:"Lire produits",update:"Modifier produits",sql:"Requête SQL (lecture)",del:"Supprimer dans produits"};
    doc.transact(()=>{
      for(const [key,label] of Object.entries(steps)){
        const c=op(label);
        cards.set("t"+key,{id:"t"+key,kind:"manual",label:"Départ "+key,x:0,y:0,config:{}});
        cards.set(key,{id:key,kind:c.kind,label,x:200,y:0,config:c.config});
        wires.set("w"+key,{id:"w"+key,source:"t"+key,sourcePort:"out",target:key,targetPort:"in"});
      }
    });
    await sleep(300);
    const run=async(key,payload,approve)=>{
      const r=await (await post(`/projects/${id}/runs`,{trigger:"t"+key,payload})).json();
      assert.ok(r.runId,t.name+" "+key+" : "+JSON.stringify(r));
      if(approve){
        await wait(()=>live.get("card:"+key)?.runId===r.runId && live.get("card:"+key)?.status==="waiting");
        assert.ok((await post(`/projects/${id}/runs/${r.runId}/decision`,{cardId:key,approved:true})).ok);
      }
      await wait(()=>["ok","error"].includes(runs.get(r.runId)?.status));
      assert.equal(runs.get(r.runId).status,"ok",t.name+" "+key+" : "+JSON.stringify(live.get("card:"+key)));
      return live.get("card:"+key).sample;
    };
    await run("add",{nom:"Lampe",prix:12.5,stock:3,ignoré:"oui"},true);
    const rows=await run("read",{nom:"Lampe"});
    const row=Array.isArray(rows)?rows[0]:rows?.first;
    assert.equal(row?.nom,"Lampe",t.name+" lecture : "+JSON.stringify(rows));
    assert.equal(Number(row.prix),12.5);
    assert.ok(row["créé"],"date lue");
    await run("update",{id:row.id,prix:15},true);
    const total=await run("sql",{sql:"SELECT count(*) AS n, max(prix) AS haut FROM produits"});
    const first=Array.isArray(total)?total[0]:total?.first;
    assert.equal(Number(first.n),1);
    assert.equal(Number(first.haut),15);
    await run("del",{id:row.id},true);
    const after=await run("sql",{sql:"select count(*) as n from produits"});
    assert.equal(Number((Array.isArray(after)?after[0]:after.first).n),0);

    // La requête libre refuse les écritures, même déguisées.
    const bad=await (await post(`/projects/${id}/runs`,{trigger:"tsql",payload:{sql:"DELETE FROM produits"}})).json();
    await wait(()=>["ok","error"].includes(runs.get(bad.runId)?.status));
    assert.equal(runs.get(bad.runId).status,"error");
    console.log("OK ·",t.name);
  }
  console.log("bases ok");
}finally{
  for(const p of providers) p.destroy();
  server?.kill();
  setTimeout(()=>process.exit(),200);
}
