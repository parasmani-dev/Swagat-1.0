import test from 'node:test';
import assert from 'node:assert/strict';
import {createWhatsAppChatStore} from '../apps/web/whatsapp-chat-store.mjs';
import {startApplication} from '../apps/web/application-server.mjs';
import {postgresEnvironment} from './support/postgres-environment.mjs';

test('chat replay protection, quotas and minimal context survive store restart',{skip:!process.env.TEST_DATABASE_URL},async t=>{
  const {db,start}=await postgresEnvironment(t);await start();
  const a=createWhatsAppChatStore(db,'fixture-secret');
  const claims=await Promise.all([a.claim('message-1'),a.claim('message-1')]);
  assert.equal(claims.filter(Boolean).length,1);
  await a.sent('message-1');
  const b=createWhatsAppChatStore(db,'fixture-secret');
  assert.equal(await b.claim('message-1'),false);
  const grants=await Promise.all(Array.from({length:10},()=>b.take('global',3,86400)));
  assert.equal(grants.filter(Boolean).length,3);
  assert.equal(await createWhatsAppChatStore(db,'fixture-secret').take('global',3,86400),false);
  await a.remember('private-number','reschedule');
  assert.equal(await b.previous('private-number'),'reschedule');
  assert.equal(await b.previous('other-number'),'unknown');
  const context=await db.query('SELECT * FROM swagat_wa_chat_context');
  assert(!JSON.stringify(context.rows).includes('private-number'));
  await b.claim('retry');await b.failed('retry',true);assert.equal(await a.claim('retry'),true);
  await b.claim('uncertain');await b.failed('uncertain',false);assert.equal(await a.claim('uncertain'),false);
});

test('patient consent uses authenticated proxy with CSRF and persists without changing SMS consent',{skip:!process.env.TEST_DATABASE_URL},async t=>{
  const {db}=await postgresEnvironment(t);
  const env={PORT:'0',HOST:'127.0.0.1',APP_ORIGIN:'http://127.0.0.1:0',ALLOW_INSECURE_LOCALHOST:'true',SUPERVISOR_SETUP_CODE:'x'.repeat(32)};
  const app=await startApplication({pool:db,env});t.after(()=>app.stop());
  const base='http://127.0.0.1:'+app.server.address().port;
  let cookie,csrf;
  async function call(path,{body,method,omitCsrf=false}={}){
    const response=await fetch(base+path,{method:method??(body?'POST':'GET'),headers:{origin:env.APP_ORIGIN,...(cookie?{cookie}:{}),...(!omitCsrf&&csrf?{'x-csrf-token':csrf}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    const data=await response.json();if(data.csrfToken)csrf=data.csrfToken;
    return {status:response.status,data};
  }
  assert.equal((await call('/patient-api/notifications/preferences')).status,401);
  assert.equal((await call('/auth/patient/register',{body:{name:'Consent Demo',mobile:'+12025559878',dateOfBirth:'1995-01-01',gender:'undisclosed'}})).status,201);
  assert.equal((await call('/patient-api/notifications/preferences')).status,403);
  assert.equal((await call('/auth/password',{body:{currentPassword:'123456',newPassword:'Private Demo Password 42!'}})).status,200);
  const initial=await call('/patient-api/notifications/preferences');assert.equal(initial.status,200);assert.equal(initial.data.whatsappOptIn,false);
  const body={whatsappOptIn:true,smsOptIn:initial.data.smsOptIn};
  assert.equal((await call('/patient-api/notifications/preferences',{method:'PATCH',body,omitCsrf:true})).status,403);
  assert.equal((await call('/patient-api/notifications/preferences',{method:'PATCH',body})).data.whatsappOptIn,true);
  assert.equal((await call('/patient-api/notifications/preferences')).data.whatsappOptIn,true);
  assert.equal((await call('/patient-api/notifications/events')).status,404);
  const off=await call('/patient-api/notifications/preferences',{method:'PATCH',body:{...body,whatsappOptIn:false}});
  assert.equal(off.data.whatsappOptIn,false);assert.equal(off.data.smsOptIn,initial.data.smsOptIn);
});
