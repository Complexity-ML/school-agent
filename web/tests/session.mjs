import {setTimeout as sleep} from "node:timers/promises";
import assert from "node:assert/strict";

export async function signup(base) {
  const email=crypto.randomUUID()+"@example.test";
  for(let i=0;i<600;i++){
    const res=await fetch(base+"/auth/signup",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({email,password:crypto.randomUUID()})}).catch(()=>null);
    if(!res){await sleep(100);continue;}
    assert.ok(res.ok,"Inscription "+res.status);
    const cookie=res.headers.get("set-cookie").split(";")[0];
    const request=(url,options={})=>fetch(url,{...options,headers:{...options.headers,cookie}});
    class Socket extends WebSocket {
      constructor(url){super(url,{headers:{cookie}});}
    }
    return {email,request,options:{WebSocketPolyfill:Socket,disableBc:true}};
  }
  throw Error("Serveur indisponible");
}
