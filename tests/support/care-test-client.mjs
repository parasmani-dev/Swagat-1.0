import {fork} from 'node:child_process';
import {once} from 'node:events';
export async function careServer(t,database){
 const child=fork(new URL('./care-server.mjs',import.meta.url),{execArgv:[],env:{...process.env,SWAGAT_HOSPITAL_DATASET:'care',CARE_DATABASE_URL:database??''},stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});
 let errors='';child.stderr.on('data',chunk=>errors+=chunk);child.stdout.resume();
 const timer=setTimeout(()=>child.kill(),20000);
 const result=await Promise.race([once(child,'message').then(([message])=>message),once(child,'exit').then(()=>{throw new Error('Care test server exited: '+errors.slice(0,1500));})]);clearTimeout(timer);if(result.error)throw new Error(result.error);
 t.after(async()=>{if(child.exitCode===null){child.send('stop');const timer=setTimeout(()=>child.kill(),5000);await once(child,'exit');clearTimeout(timer);}});
 return {origin:result.origin,async request(path,{method,body,token,key}={}){const response=await fetch(result.origin+'/v1'+path,{method:method??(body?'POST':'GET'),headers:{...(body?{'content-type':'application/json'}:{}),...(token?{authorization:'Bearer '+token}:{}),...(key?{'idempotency-key':key}:{})},...(body?{body:JSON.stringify(body)}:{})});return{status:response.status,data:await response.json()};}};
}
