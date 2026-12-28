import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresEnvironment} from './support/postgres-environment.mjs';
import {createNotificationApi} from '../apps/web/client.mjs';
import {createNotificationRunner} from '../apps/web/notification-worker.mjs';
import {createMetaWhatsAppSender} from '../apps/web/meta-whatsapp.mjs';
import {runReportDelayLoop} from '../apps/web/report-delay-loop.mjs';

for(const appointments of [false,true])test(`notification loop polls only ${appointments?'appointments':'reports'}`,async()=>{
 const controller=new AbortController(),reads=[],claims=[];
 const serviceApi={
  async pendingEvents(kind){reads.push(kind);return [{eventId:kind,type:kind==='appointments'?'appointment.confirmed':'report.delayed'}];},
  async events(){throw Error('Full ledger must not be scanned');},
  async claimAppointmentNotification(id){claims.push(id);return {channel:'NONE',reason:'STALE'};},
  async claimReportDelay(id){claims.push(id);return {channel:'NONE',reason:'STALE'};},
  async reportDelayCallback(){throw Error('No callback expected');},
 };
 await runReportDelayLoop({serviceApi,sender:{},appointments,signal:controller.signal,onResults(){controller.abort();},onError(error){throw error;}});
 assert.deepEqual(reads,[appointments?'appointments':'reports']);assert.deepEqual(claims,reads);
});

test('Meta appointment rejection retries after backoff while an ambiguous send retains its claim',{skip:!process.env.TEST_DATABASE_URL},async t=>{
 const {db,start}=await postgresEnvironment(t);const {origin,request}=await start();
 const challenge=await request('/verification/challenges',{method:'POST',body:{patientId:'100001'}});
 const verified=await request('/verification/confirm',{method:'POST',body:{challengeId:challenge.data.challengeId,code:'123456'}});
 const token=verified.data.accessToken;
 const book=slotId=>request('/appointments',{method:'POST',token,key:slotId,body:{slotId,confirmedByPatient:true}});
 assert.equal((await book('slot-1')).status,201);
 const serviceApi=createNotificationApi({baseUrl:origin+'/v1'});let sends=0;
 const sender=createMetaWhatsAppSender({accessToken:'fixture',phoneNumberId:'123',fetcher:async()=>{
  sends++;return sends===1?new Response('temporarily rejected',{status:503}):Response.json({messages:[{id:'accepted-message'}]});
 }});
 const run=createNotificationRunner({serviceApi,sender});
 const [failed]=await run();assert.equal(failed.reason,'PROVIDER_ERROR');
 const claim=await db.query("SELECT claim_until < 'infinity'::timestamptz AS finite FROM swagat_appointment_notification_claims WHERE event_id=$1",[failed.eventId]);assert.equal(claim.rows[0].finite,true);
 assert.deepEqual(await run(),[]);assert.equal(sends,1);
 await db.query("UPDATE swagat_appointment_notification_claims SET claim_until=now()-interval '1 second' WHERE event_id=$1",[failed.eventId]);
 assert.equal((await run())[0].status,'SENT');assert.equal(sends,2);assert.deepEqual(await run(),[]);
 assert.equal((await book('slot-2')).status,201);let uncertainSends=0;
 const uncertain=createNotificationRunner({serviceApi,sender:createMetaWhatsAppSender({accessToken:'fixture',phoneNumberId:'123',fetcher:async()=>{uncertainSends++;throw Error('Response lost');}})});
 const [unknown]=await uncertain();assert.equal(unknown.reason,'PROVIDER_OUTCOME_UNKNOWN');
 const retained=await db.query("SELECT claim_until = 'infinity'::timestamptz AS permanent FROM swagat_appointment_notification_claims WHERE event_id=$1",[unknown.eventId]);assert.equal(retained.rows[0].permanent,true);
 assert.deepEqual(await uncertain(),[]);assert.equal(uncertainSends,1);
});
