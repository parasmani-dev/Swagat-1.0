import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {postgresEnvironment} from './support/postgres-environment.mjs';
import {createAccountStore} from '../apps/api/persistence/accounts.mjs';
import {createNotificationApi} from '../apps/web/client.mjs';
import {runReportDelayLoop} from '../apps/web/report-delay-loop.mjs';

test('account-backed notification workers and delivery callbacks use only the private service token', {skip:!process.env.TEST_DATABASE_URL}, async t=>{
  const {db,start}=await postgresEnvironment(t);
  const accounts=createAccountStore(db);
  const serviceToken=randomBytes(32).toString('base64url');
  const authRoles=[];
  const {origin,request}=await start({serviceToken,authenticateSession:async(token,role)=>{
    authRoles.push(role);
    return accounts.authenticate(token,role);
  }});
  await accounts.migrate();
  const serviceApi=createNotificationApi({baseUrl:origin+'/v1',serviceToken});
  for(const kind of ['appointments','reports']){
    const response=await request('/notifications/events/pending?kind='+kind,{token:serviceToken});
    assert.equal(response.status,200,'valid private service token must not require a browser account');
    assert(Array.isArray(response.data));
  }
  assert.deepEqual(authRoles,[],'service credentials must not enter the patient/staff session verifier');
  for(const appointments of [true,false]){
    const controller=new AbortController(),errors=[],results=[];
    await runReportDelayLoop({serviceApi,appointments,signal:controller.signal,sender:{tracksMetaDelivery:true},
      onResults(value){results.push(value);controller.abort();},
      onError(error){errors.push(error.status);controller.abort();},
    });
    assert.deepEqual(errors,[]);assert.equal(results.length,1);
  }
  await serviceApi.recordMetaStatus('fixture-message','DELIVERED');
  await serviceApi.recordMetaStatus('fixture-message','SENT');
  assert.equal((await db.query('SELECT status FROM swagat_meta_whatsapp_deliveries WHERE message_id=$1',['fixture-message'])).rows[0].status,'DELIVERED');
  for(const token of [undefined,'wrong-service','mock-service']){
    const response=await request('/notifications/events/pending?kind=appointments',{token});
    assert.equal(response.status,token?403:401);
    assert.equal((await request('/notifications/whatsapp/status',{token,method:'POST',body:{messageId:'denied-message',status:'READ'}})).status,token?403:401);
  }
  assert.equal((await db.query('SELECT 1 FROM swagat_meta_whatsapp_deliveries WHERE message_id=$1',['denied-message'])).rowCount,0);
  assert.equal((await request('/notifications/preferences',{token:serviceToken})).status,403,'service token cannot impersonate a patient');
  assert.equal((await request('/staff/hospital',{token:serviceToken})).status,403,'service token cannot impersonate staff');
  const registered=await accounts.register({name:'Fictional Auth Tester',mobile:'+12025559873',dateOfBirth:'1996-01-01',gender:'undisclosed'},'patient','test-ip');
  assert.equal((await request('/appointments',{token:registered.token})).status,403,'password-change gate remains enforced');
  await accounts.changePassword(registered.user,registered.token,{currentPassword:'123456',newPassword:'Private Auth Test Password 42!'});
  assert.equal((await request('/appointments',{token:registered.token})).status,200,'verified account authentication remains functional');
  assert.equal((await request('/notifications/events/pending?kind=reports',{token:registered.token})).status,403,'patient account cannot impersonate service');
});
