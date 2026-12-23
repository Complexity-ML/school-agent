import {spawn} from "node:child_process";
import {setTimeout as sleep} from "node:timers/promises";
import assert from "node:assert/strict";
import {signup} from "./session.mjs";
import {WebsocketProvider} from "y-websocket";
import * as Y from "yjs";

const address="127.0.0.1:38085", base="http://"+address+"/api";
const server=spawn("target/debug/school-agent-server",[],{stdio:"inherit",env:{
  SCHOOL_AGENT_ADDR:address,DATABASE_URL:"postgres://school_agent:school_agent@127.0.0.1:35432/school_agent"}});
async function call(user,path,method="GET",body,status=200){
  const res=await user.request(base+path,{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const text=await res.text();
  assert.equal(res.status,status,method+" "+path+" "+text);
  return text && JSON.parse(text);
}
async function wait(check){
  for(let i=0;i<60;i++){if(await check())return;await sleep(100)}
  throw Error("Synchronisation expirée");
}
let provider;
try{
  const owner=await signup(base), guest=await signup(base), outsider=await signup(base);
  assert.equal((await fetch(base+"/projects")).status,401);
  const team=await call(owner,"/teams","POST",{name:"Support"});
  const p=await call(owner,"/projects","POST",{name:"Privé"},201);
  const path="/projects/"+p.id;
  const grant=role=>call(owner,"/teams/"+team.id+"/members","PUT",{email:guest.email,role},204);
  await grant("reader");
  assert.equal((await call(guest,"/teams"))[0].members.length,2);
  await call(guest,path,"GET",undefined,404);
  await call(owner,path,"PATCH",{destination:team.id});
  await call(outsider,path,"GET",undefined,404);
  await call(guest,path,"PATCH",{name:"non"},403);
  await call(guest,path,"DELETE",undefined,403);
  await call(guest,"/projects","POST",{name:"non",teamId:team.id},403);
  const doc=new Y.Doc();
  provider=new WebsocketProvider("ws://"+address+"/ws",p.id,doc,guest.options);
  await wait(()=>provider.synced);
  const write=id=>doc.getMap("zones").set(id,{id,label:id,color:"blue",x:1,y:2,width:300,height:200});
  write("interdit");
  await sleep(350);
  assert.equal((await call(owner,path+"/canvas")).zones.length,0);
  await grant("editor");
  await call(guest,path,"PATCH",{name:"Partagé"});
  await call(guest,path,"PATCH",{archive:true},403);
  provider.destroy();
  doc.destroy();
  provider=new WebsocketProvider("ws://"+address+"/ws",p.id,new Y.Doc(),guest.options);
  await wait(()=>provider.synced);
  provider.doc.getMap("zones").set("ok",{id:"ok",label:"ok",color:"blue",x:1,y:2,width:300,height:200});
  await wait(async()=> (await call(owner,path+"/canvas")).zones.length===1);
  const env=await call(owner,"/environments","POST",{name:"Source",document:{capabilities:[{id:"x",name:"Job",kind:"resource"}]}});
  const source="/environments/"+env.id;
  await call(guest,source,"GET",undefined,404);
  await call(owner,path+source,"PUT",null,204);
  await call(guest,source);
  await call(guest,source,"DELETE",undefined,404);
  const copy=await call(guest,path+"/copy","POST");
  assert.equal((await call(guest,"/projects/"+copy.id+"/canvas")).zones[0].id,"ok");
  await call(owner,"/projects/"+copy.id,"GET",undefined,404);
  await grant(null);
  await wait(()=>!provider.wsconnected);
  await call(guest,path,"GET",undefined,404);
  await call(guest,source,"GET",undefined,404);
  await grant("admin");
  await call(guest,path,"PATCH",{archive:true});
  await call(owner,path,"GET",undefined,404);
  assert.equal((await call(owner,"/archive"))[0].id,p.id);
  await call(owner,"/archive/"+p.id,"POST",undefined,204);
  await call(owner,path,"PATCH",{destination:"personal"});
  await call(guest,path,"GET",undefined,404);
  await call(owner,path,"DELETE",undefined,204);
  await call(owner,path,"GET",undefined,404);
  console.log("OK · trois comptes, rôles, WebSocket, environnements, copie, révocation, déplacement, archive et suppression");
}finally{
  provider?.destroy();
  provider?.doc.destroy();
  server.kill();
}
