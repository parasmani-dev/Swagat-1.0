import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {startFrontend} from '../apps/web/frontend-server.mjs';
const routes=['/','/workspaces.html','/patient','/pin','/reception','/hospital','/nurse','/calling','/phone-call','/browser-call.html','/index.html','/not-found.html'];
async function runtime(t,extra={}){const app=await startFrontend({env:{PORT:'0',HOST:'127.0.0.1',...extra}});t.after(()=>app.stop());return 'http://127.0.0.1:'+app.server.address().port;}
test('frontend starts with no provider or database configuration and serves every public page',async t=>{
 const origin=await runtime(t);const health=await fetch(origin+'/health').then(r=>r.json());assert.equal(health.ok,true);assert.equal(health.backendConfigured,false);
 for(const route of routes){const response=await fetch(origin+route);assert.equal(response.status,200,route);const html=await response.text();assert.match(html,/<title>/);assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.match(response.headers.get('permissions-policy'),/microphone=\(\)/);}
 const head=await fetch(origin+'/patient',{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
 for(const [url,type] of [['/design-system.css','text/css'],['/workspace-shell.js','text/javascript'],['/fonts/geist-mono-latin-wght-normal.woff2','font/woff2'],['/landing/aetherfield/icon-clarity.svg','image/svg+xml']]){const response=await fetch(origin+url);assert.equal(response.status,200);assert(response.headers.get('content-type').startsWith(type));}
});
test('calling remains disabled even if deployment has provider-shaped credentials',async t=>{
 const origin=await runtime(t,{OPENAI_API_KEY:'unused-test-value',SARVAM_API_KEY:'unused-test-value',SWAGAT_RECEPTION_PHONE:'080 4027 0332'});const config=await fetch(origin+'/calling-config').then(r=>r.json());assert.equal(config.phone.number,'080 4027 0332');assert.equal(config.phone.dial,null);assert.equal(config.phone.available,false);assert.equal(config.browser.available,false);assert.equal(config.browser.mode,'frontend-preview');assert(!JSON.stringify(config).includes('unused-test-value'));
});
test('missing services fail clearly, unknown routes return a branded 404, and unsafe file paths stay private',async t=>{
 const origin=await runtime(t);
 for(const route of ['/patient-mode','/patient-api/appointments','/v1/staff/hospital']){const response=await fetch(origin+route);assert.equal(response.status,503);assert.match((await response.json()).message,/not connected/i);}
 for(const route of ['/missing','/.env','/%2e%2e/package.json','/../package.json']){const response=await fetch(origin+route);assert.equal(response.status,404);assert.match(await response.text(),/Page not found/);}
 assert.equal((await fetch(origin+'/patient',{method:'POST'})).status,405);
 const invalid=await new Promise((resolve,reject)=>{request(origin,{path:'/%E0%A4%A'},response=>{response.resume();resolve(response.statusCode);}).on('error',reject).end();});assert.equal(invalid,400);
});
test('optional backend proxy uses an explicit origin and preserves bearer authorization without starting workers',async t=>{
 let auth;const backend=createServer((req,res)=>{auth=req.headers.authorization;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,path:req.url}));});backend.listen(0,'127.0.0.1');await once(backend,'listening');t.after(()=>new Promise(resolve=>backend.close(resolve)));
 const origin=await runtime(t,{SWAGAT_API_ORIGIN:'http://127.0.0.1:'+backend.address().port});const response=await fetch(origin+'/patient-api/appointments',{headers:{authorization:'Bearer synthetic-patient-token'}});assert.equal(response.status,200);assert.equal((await response.json()).path,'/v1/appointments');assert.equal(auth,'Bearer synthetic-patient-token');assert.equal((await fetch(origin+'/patient-api/staff/hospital')).status,404);
});
test('invalid deployment configuration is rejected before listening',async()=>{await assert.rejects(startFrontend({env:{PORT:'invalid'}}),/PORT/);await assert.rejects(startFrontend({env:{PORT:'0',SWAGAT_API_ORIGIN:'https://api.example/v1'}}),/origin/);});
