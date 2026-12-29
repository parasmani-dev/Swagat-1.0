import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import test from 'node:test';
import { buildCareDataset, parseCsv } from '../apps/api/hospital/care-dataset.mjs';
import { scheduleSheetCsv } from '../apps/web/google-schedule-sheet.mjs';

process.env.SWAGAT_HOSPITAL_DATASET='care';
const {sourceRows}=buildCareDataset();
const keys=[...Object.keys(sourceRows[0]),'booking_status','patient_id'];
const slotId='DOC-001-2026-12-28-1100';

test('missing Sheets settings and an invalid interval leave the app online with auto-sync disabled', {skip:!process.env.TEST_DATABASE_URL}, async t=>{
  const {postgresEnvironment}=await import('./support/postgres-environment.mjs');
  const {startApplication}=await import('../apps/web/application-server.mjs');
  const {db}=await postgresEnvironment(t);
  const env={PORT:'0',HOST:'127.0.0.1',APP_ORIGIN:'https://swagat.example.test',SWAGAT_DEMO_ACCOUNTS:'true',
    SWAGAT_GOOGLE_SHEET_AUTO_SYNC:'true',SWAGAT_GOOGLE_SHEET_POLL_SECONDS:'30\\'};
  let googleCalls=0;
  const warn=t.mock.method(console,'warn',()=>{});
  const app=await startApplication({pool:db,env,googleFetch:async()=>{googleCalls++;throw Error('unexpected Google call');}});
  t.after(()=>app.stop());
  const base='http://127.0.0.1:'+app.server.address().port;
  assert.equal((await fetch(base+'/health')).status,200);
  const config=await fetch(base+'/frontend-config').then(r=>r.json());
  assert.equal(config.googleScheduleAutoSync,false);
  assert.equal(config.googleScheduleAutoSyncMisconfigured,true);
  assert.equal(googleCalls,0);
  assert.match(warn.mock.calls[0].arguments[0],/missing SWAGAT_GOOGLE_SHEET_ID, SWAGAT_GOOGLE_SHEET_GID, SWAGAT_GOOGLE_SERVICE_ACCOUNT_JSON/);
  assert.match(warn.mock.calls[0].arguments[0],/SWAGAT_GOOGLE_SHEET_POLL_SECONDS must be an integer/);
});
function sheetRows(){
  return [keys,...sourceRows.map(row=>[
    ...Object.entries(row).map(([key,value])=>['start_time','end_time'].includes(key)?value.replace(/^0/,''):value),
    row.slot_id===slotId?'unavailable':'available',
  ])];
}

test('Google pull handles the linked tab’s time display and rejects changed roster data',()=>{
  const values=sheetRows();
  const result=scheduleSheetCsv(values,sourceRows);
  assert.equal(result.rows,3162);
  assert.equal(result.normalizedStatuses,1);
  assert.equal(parseCsv(result.csv).find(row=>row.slot_id===slotId).booking_status,'blocked');
  values[1][keys.indexOf('doctor_name')]='Changed name';
  assert.throws(()=>scheduleSheetCsv(values,sourceRows),/Roster fields changed/);
  assert.throws(()=>scheduleSheetCsv(sheetRows().slice(0,-1),sourceRows),/Keep all 3162/);
});

test('authorized pull and sync change PostgreSQL availability in both browser and voice', {skip:!process.env.TEST_DATABASE_URL}, async t=>{
  const {postgresEnvironment}=await import('./support/postgres-environment.mjs');
  const {startApplication}=await import('../apps/web/application-server.mjs');
  const {db}=await postgresEnvironment(t);
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'}});
  const secret=randomUUID()+randomUUID();
  const origin='https://swagat.example.test';
  const env={PORT:'0',HOST:'127.0.0.1',APP_ORIGIN:origin,SWAGAT_DEMO_ACCOUNTS:'true',
    SWAGAT_BROWSER_CALLS_ENABLED:'true',SWAGAT_BROWSER_VOICE_SECRET:secret,
    SWAGAT_BROWSER_VOICE_WSS:'wss://voice.example.test/conversation',
    SWAGAT_GOOGLE_SHEET_ID:'test-sheet',SWAGAT_GOOGLE_SHEET_GID:'1496706560',
    SWAGAT_GOOGLE_SERVICE_ACCOUNT_JSON:JSON.stringify({type:'service_account',client_email:'test@example.test',private_key:privateKey}),
  };
  let pulls=0;
  const googleFetch=async (url, options)=>{
    if(url==='https://oauth2.googleapis.com/token'){
      const [,payload]=options.body.get('assertion').split('.');
      assert.equal(JSON.parse(Buffer.from(payload,'base64url')).scope,'https://www.googleapis.com/auth/spreadsheets.readonly');
      return Response.json({access_token:'fixture-token'});
    }
    assert.equal(options.headers.authorization,'Bearer fixture-token');
    if(!url.includes('/values/'))return Response.json({sheets:[{properties:{sheetId:1496706560,title:'Care allocations',gridProperties:{rowCount:3165,columnCount:18}}}]});
    assert.match(decodeURIComponent(url), /test-sheet\/values\/'Care allocations'/);
    pulls++;
    return Response.json({values:sheetRows()});
  };
  const app=await startApplication({pool:db,env,googleFetch,clock:()=>Date.parse('2026-12-27T00:00:00Z')});
  t.after(()=>app.stop());
  const base='http://127.0.0.1:'+app.server.address().port;
  async function request(path,body,session,headers={}){
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',
      headers:{origin,'content-type':'application/json',...(session?{cookie:session.cookie,'x-csrf-token':session.csrf}:{}),...headers},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),
    });
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  async function login(role,identity){
    const result=await request('/auth/login',{role,...identity,password:'123456'});
    assert.equal(result.status,200,JSON.stringify(result.data));
    return {cookie:result.cookie,csrf:result.data.csrfToken};
  }
  const supervisor=await login('supervisor',{email:'supervisor@swagat.demo'});
  const patient=await login('patient',{patientId:'200001'});
  const pull='/v1/staff/schedule/google-sheet';
  assert.equal((await request(pull,{})).status,401);
  assert.equal((await request(pull,{},patient)).status,403);
  assert.equal((await request(pull,{},supervisor,{'x-csrf-token':'wrong'})).status,403);
  assert.equal(pulls,0);
  const started=await request('/browser-voice/start',{callId:randomUUID()},patient);
  assert.equal(started.status,201,JSON.stringify(started.data));
  const voiceHeaders={'x-swagat-voice-key':secret};
  const claimed=await request('/browser-voice/internal/claim',{ticket:started.data.ticket},null,voiceHeaders);
  assert.equal(claimed.status,200);
  const path='/slots?doctorId=DOC-001';
  const voice=()=>request('/browser-voice/internal/api',{callId:claimed.data.callId,method:'GET',path},null,voiceHeaders);
  const browser=()=>request('/patient-api'+path,undefined,patient);
  const contains=async lookup=>{
    const response=await lookup();
    assert.equal(response.status,200,JSON.stringify(response.data));
    return response.data.some(slot=>slot.slotId===slotId);
  };
  assert(await contains(browser));
  assert(await contains(voice));
  const pulled=await request(pull,{},supervisor);
  assert.equal(pulled.status,200);
  assert.equal(pulls,1);
  const {csv}=pulled.data;
  const validated=await request('/v1/staff/schedule/validate',{csv},supervisor);
  assert.equal(validated.status,200);
  assert.equal(validated.data.changedSlots,1);
  assert(await contains(browser));
  const synced=await request('/v1/staff/schedule/sync',{csv,validationToken:validated.data.validationToken},supervisor);
  assert.equal(synced.status,200);
  assert.equal(synced.data.changedSlots,1);
  const overview=await request('/v1/staff/hospital',undefined,supervisor);
  assert.equal(overview.status,200);
  assert.equal(overview.data.slots.find(slot=>slot.slot_id===slotId).booking_status,'blocked');
  assert.equal(await contains(browser),false);
  assert.equal(await contains(voice),false);

  const {createScheduleAllocations}=await import('../apps/api/hospital/schedule-allocations.mjs');
  const allocations=createScheduleAllocations(db,(status,code,message)=>{throw Object.assign(new Error(message),{status,code});});
  const {createGoogleScheduleAutoSync}=await import('../apps/web/google-schedule-auto-sync.mjs');
  const values=sheetRows();
  const editedId='DOC-001-2026-12-28-1130';
  const existingManualId='DOC-001-2026-12-28-1200';
  const appBookedId='DOC-001-2026-12-28-1230';
  const mark=(id,status)=>{values.find(row=>row[0]===id)[keys.indexOf('booking_status')]=status;};
  await db.query("UPDATE swagat_slots SET allocation_status='blocked' WHERE slot_id=$1",[existingManualId]);
  const booking=await request('/patient-api/appointments',{slotId:appBookedId,confirmedByPatient:true},patient,{'idempotency-key':randomUUID()});
  assert.equal(booking.status,201,JSON.stringify(booking.data));
  const sourceId='test-sheet:1496706560';
  let finish;
  const firstPoll=new Promise(resolve=>{finish=resolve;});
  const worker=createGoogleScheduleAutoSync({
    pull:async()=>scheduleSheetCsv(values,sourceRows),sourceId,intervalMs:60000,
    allocations:{
      googleSheetRevision:allocations.googleSheetRevision,
      async syncGoogleSheetEdits(input){try{return await allocations.syncGoogleSheetEdits(input);}finally{finish();}},
    },
  });
  worker.start();
  try{await firstPoll;}finally{await worker.stop();}
  assert.equal(await worker.revision(),'1');
  const state=async id=>(await db.query('SELECT allocation_status FROM swagat_slots WHERE slot_id=$1',[id])).rows[0].allocation_status;
  assert.equal(await state(existingManualId),'blocked');
  assert.equal(await state(editedId),'available');
  const apply=expectedRevision=>allocations.syncGoogleSheetEdits({sourceId,expectedRevision,csv:scheduleSheetCsv(values,sourceRows).csv});

  mark(editedId,'unavailable');
  assert.deepEqual(await apply('1'),{changedSlots:1});
  assert.equal(await state(editedId),'blocked');
  assert.equal(await state(existingManualId),'blocked');
  assert.deepEqual(await apply('1'),{changedSlots:0,stale:true});
  const lookup='/slots?doctorId=DOC-001';
  assert(!(await request('/patient-api'+lookup,undefined,patient)).data.some(row=>row.slotId===editedId));
  assert(!(await request('/browser-voice/internal/api',{callId:claimed.data.callId,method:'GET',path:lookup},null,voiceHeaders)).data.some(row=>row.slotId===editedId));

  mark(appBookedId,'unavailable');
  mark(editedId,'available');
  await assert.rejects(apply('2'),{code:'APP_RESERVATION'});
  assert.equal(await state(editedId),'blocked');
  assert.equal(await state(appBookedId),'available');
  const appointments=await request('/patient-api/appointments',undefined,patient);
  assert(appointments.data.some(item=>item.appointmentId===booking.data.appointmentId&&item.status==='CONFIRMED'));
  assert.equal(await worker.revision(),'2');
  mark(appBookedId,'available');
  assert.deepEqual(await apply('2'),{changedSlots:1});
  assert.equal(await state(editedId),'available');
});
