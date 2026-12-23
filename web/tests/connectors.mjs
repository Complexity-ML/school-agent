import {spawn} from "node:child_process";
import {createHash,randomBytes} from "node:crypto";
import assert from "node:assert/strict";
import {signup} from "./session.mjs";
const address="127.0.0.1:38086", origin="http://"+address;
const server=spawn("target/debug/school-agent-server",[],{stdio:"inherit",env:{
  TEMPORAL_ADDRESS:process.env.TEMPORAL_ADDRESS??"127.0.0.1:37233",SCHOOL_AGENT_ADDR:address,SCHOOL_AGENT_PUBLIC_URL:origin,
  DATABASE_URL:process.env.DATABASE_URL??"postgres://school_agent:school_agent@127.0.0.1:35433/school_agent"}});
const headers={"content-type":"application/json"};
const grants=origin+"/api/connectors";
let token,session,seq=0;
async function rpc(method,params,notify=false) {
  const r=await fetch(origin+"/mcp",{method:"POST",headers:{...headers,accept:"application/json, text/event-stream",
    authorization:"Bearer "+token.access_token,...session && {"mcp-session-id":session,"mcp-protocol-version":"2025-06-18"}},
    body:JSON.stringify({jsonrpc:"2.0",...!notify&&{id:++seq},method,params}),signal:AbortSignal.timeout(6000)});
  if(r.status===401)return 401;
  assert.ok(r.ok,"MCP "+r.status);
  session??=r.headers.get("mcp-session-id");
  if(notify)return;
  if(r.headers.get("content-type").includes("application/json"))return (await r.json()).result;
  let data="";
  for await (const chunk of r.body){
    data+=Buffer.from(chunk).toString();
    for(const line of data.split("\n").slice(0,-1)){
      if(line.startsWith("data:") && line.includes('"jsonrpc"')){
        const msg=JSON.parse(line.slice(5));
        assert.ok(msg.result,JSON.stringify(msg.error));
        return msg.result;
      }
    }
  }
  throw Error("Réponse MCP absente");
}
async function call(name,args={},fail=false) {
  const r=await rpc("tools/call",{name,arguments:args});
  assert.equal(!!r.isError,fail,r.content[0].text.slice(0,100));
  if(!fail)return JSON.parse(r.content[0].text);
}
try {
  const a=await signup(origin+"/api"), b=await signup(origin+"/api");
  const redirect_uri="http://127.0.0.1:39876/callback";
  const {client_id}=await (await fetch(origin+"/oauth/register",{method:"POST",headers,
    body:JSON.stringify({client_name:"Test MCP",redirect_uris:[redirect_uri]})})).json();
  const code_verifier=randomBytes(32).toString("base64url");
  const code_challenge=createHash("sha256").update(code_verifier).digest("base64url");
  const auth=await a.request(origin+"/oauth/authorize",{method:"POST",redirect:"manual",body:new URLSearchParams({
    client_id,mode:"session",redirect_uri,code_challenge,code_challenge_method:"S256",response_type:"code",scope:"school-agent",resource:origin+"/mcp"})});
  assert.equal(auth.status,303);
  const code=new URL(auth.headers.get("location")).searchParams.get("code");
  const exchange=async params=>(await fetch(origin+"/oauth/token",{method:"POST",body:new URLSearchParams({client_id,...params})})).json();
  token=await exchange({grant_type:"authorization_code",code,code_verifier,redirect_uri});
  assert.ok(token.access_token);
  const list=async u=>(await (await u.request(grants)).json()).grants;
  const [g]=await list(a);
  assert.equal(g.canEdit,false);
  assert.deepEqual(await list(b),[]);
  const edit=(u,canEdit)=>u.request(grants+"/"+g.id,{method:"PATCH",headers,body:JSON.stringify({canEdit})});
  assert.equal((await edit(b,true)).status,404);
  await rpc("initialize",{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"Test",version:"1"}});
  await rpc("notifications/initialized",{},true);
  assert.ok((await rpc("tools/list",{})).tools.some(t=>t.name==="edit_canvas"));
  await call("create_project",{name:"Refus"},true);
  assert.equal((await edit(a,true)).status,204);
  token=await exchange({grant_type:"refresh_token",refresh_token:token.refresh_token});
  assert.ok(token.access_token);
  assert.equal((await call("list_workspaces")).connectorCanEdit,true);
  assert.ok((await call("list_card_types")).some(k=>k.kind==="manual"));
  const {project,revision}=await call("create_project",{name:"Brouillon MCP"});
  const project_id=project.id;
  const changes=[
    {collection:"zones",id:"z",action:"add",fields:{label:"Entrée",x:0,y:0,width:620,height:300,color:"#115577"}},
    {collection:"cards",id:"a",action:"add",fields:{kind:"manual",label:"Manuel",x:20,y:60,zoneId:"z"}},
    {collection:"cards",id:"b",action:"add",fields:{kind:"map_fields",label:"Champs",x:350,y:60,zoneId:"z"}},
    {collection:"wires",id:"w",action:"add",fields:{source:"a",sourcePort:"out",target:"b",targetPort:"in"}}
  ];
  const batch={project_id,revision,changes,dry_run:false};
  await call("edit_canvas",{...batch,dry_run:true});
  await call("edit_canvas",{...batch,changes:changes.slice(1)},true);
  assert.equal((await call("get_project",{project_id})).cards.length,0);
  const applied=await call("edit_canvas",batch);
  assert.equal(applied.cards,2);
  assert.equal((await call("get_project",{project_id})).revision,applied.revision);
  await call("edit_canvas",batch,true);
  await call("edit_canvas",{...batch,revision:applied.revision,changes:[
    {collection:"cards",id:"b",action:"update",fields:{label:"Client",config:{mapping:"contact = email"}}},
    {collection:"wires",id:"w",action:"remove"}]});
  const canvas=await (await a.request(origin+"/api/projects/"+project_id+"/canvas")).json();
  assert.equal(canvas.wires.length,0);
  assert.equal(canvas.cards.find(c=>c.id==="b").label,"Client");
  assert.ok((await list(a))[0].lastUsedAt);
  await call("create_team",{name:"Equipe"},true);
  assert.equal((await a.request(grants+"/"+g.id,{method:"PATCH",headers,body:JSON.stringify({canManage:true,canBounds:true})})).status,204);
  const team=await call("create_team",{name:"Equipe"});
  const invite=await call("invite_team_member",{team_id:team.id,email:b.email,role:"reader"});
  assert.equal((await call("list_invitations"))[0].id,invite.id);
  assert.equal((await b.request(origin+"/api/invitations/"+invite.id,{method:"POST",headers,body:JSON.stringify({action:"accept"})})).status,204);
  assert.equal((await call("list_teams"))[0].members.length,2);
  await call("manage_team_member",{team_id:team.id,email:b.email,role:"editor"});
  await call("manage_team_member",{team_id:team.id,email:b.email,role:"remove"});
  const resource=await call("import_environment",{name:"Inventaire",document:{capabilities:[{id:"stock",kind:"resource",name:"Stocks",fields:["ok"]}]}});
  const pid=(await call("create_project",{name:"Bornes"})).project.id;
  const arg={project_id:pid};
  const link={...arg,environment_id:resource.id,link:true};
  await call("link_environment",link);
  const palette=await call("get_project_palette",arg);
  assert.ok(!palette.builtins.includes("postgres"));
  const source=palette.sources[0].cards[0];
  assert.equal(source.kind,"source_resource");
  await call("set_bounded_automation",{...arg,enabled:true});
  const rev=(await call("get_project",arg)).revision;
  const chain=[["a","manual",{}],["b",source.kind,source.config],["c","bounds",{review_mode:"adaptive",observe_secs:0,promote_after:1}],["d","verify",{check:"error_rate"}]];
  const steps=chain.map(([id,kind,config],i)=>({collection:"cards",id,action:"add",fields:{label:id,kind,config,x:300*i,y:0}}));
  for(let i=1;i<chain.length;i++)steps.push({collection:"wires",id:"w"+i,action:"add",fields:{source:chain[i-1][0],sourcePort:"out",target:chain[i][0],targetPort:"in"}});
  await call("edit_canvas",{...arg,revision:rev,dry_run:false,changes:steps});
  const launch=()=>a.request(origin+"/api/projects/"+pid+"/runs",{method:"POST",headers,body:JSON.stringify({trigger:"a",payload:[{ok:true},{ok:true}]})});
  const run=await launch();
  assert.ok(run.ok,await run.text());
  async function check(test){
    for(let i=0;i<80;i++){
      const state=await call("get_bounded_automation",arg);
      if(test(state))return state;
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    throw Error("Contrôle indisponible "+JSON.stringify(await call("get_status",arg)).slice(0,350));
  }
  const first=(await check(x=>x.reviews[0]?.pending)).reviews[0];
  const decision={...arg,review_id:first.id,action:"hold",reason:"Contrôle conforme, maintenir le palier"};
  await call("review_batch",decision);
  await call("review_batch",decision,true);
  const next=(await check(x=>x.reviews[0]?.batch===2)).reviews[0];
  await call("review_batch",{...decision,review_id:next.id,action:"continue"});
  await check(x=>x.bounds[0].state.confidence===2);
  await call("link_environment",{...link,link:false});
  assert.equal((await launch()).status,400);
  console.log("OK · équipe, invitation, droits, palette, exécution Temporal, contrôle de deux lots et détachement");
  await edit(a,false);
  await call("create_project",{name:"Refus"},true);
  assert.equal((await a.request(grants+"/"+g.id,{method:"DELETE"})).status,204);
  assert.equal(await rpc("tools/list",{}),401);
  assert.equal((await exchange({grant_type:"refresh_token",refresh_token:token.refresh_token})).error,"invalid_grant");
  console.log("OK · OAuth, isolation, renouvellement, édition Yjs, aperçu, conflits et révocation");
} finally {server.kill();}
