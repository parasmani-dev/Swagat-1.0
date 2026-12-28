import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {startApplication} from '../apps/web/application-server.mjs';
process.env.SWAGAT_HOSPITAL_DATASET='care';

test('six-digit demo password mode rejects non-local and production deployments',async()=>{
 const common={PORT:'0',SUPERVISOR_SETUP_CODE:'x'.repeat(32),SWAGAT_LOCAL_DEMO_PASSWORDS:'true'};
 for(const env of [
  {...common,APP_ORIGIN:'https://hospital.example',HOST:'127.0.0.1'},
  {...common,APP_ORIGIN:'http://127.0.0.1:0',ALLOW_INSECURE_LOCALHOST:'true',HOST:'0.0.0.0'},
  {...common,APP_ORIGIN:'http://127.0.0.1:0',ALLOW_INSECURE_LOCALHOST:'true',HOST:'127.0.0.1',NODE_ENV:'production'},
 ])await assert.rejects(startApplication({pool:{},env}),/Six-digit demo passwords require/);
});

test('six-digit passwords work only with explicit local demo mode',{skip:!process.env.TEST_DATABASE_URL},async t=>{
 const {postgresEnvironment}=await import('./support/postgres-environment.mjs');const {db}=await postgresEnvironment(t);
 const env={PORT:'0',HOST:'127.0.0.1',APP_ORIGIN:'http://127.0.0.1:0',ALLOW_INSECURE_LOCALHOST:'true',SWAGAT_LOCAL_DEMO_PASSWORDS:'true',SUPERVISOR_SETUP_CODE:'x'.repeat(32)};
 let app=await startApplication({pool:db,env});t.after(()=>app?.stop());
 let base='http://127.0.0.1:'+app.server.address().port;
 const post=async(path,body)=>{const r=await fetch(base+path,{method:'POST',headers:{origin:env.APP_ORIGIN,'content-type':'application/json'},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
 const input={email:'local-demo@example.test',password:'123456',role:'supervisor'};
 assert.equal((await post('/auth/supervisor/register',{...input,name:'Local Demo',setupCode:env.SUPERVISOR_SETUP_CODE})).status,201);
 assert.equal((await post('/auth/login',input)).status,200);
 assert.equal((await post('/auth/login',{...input,password:'abcdef'})).status,400);
 let config=await fetch(base+'/auth/config').then(r=>r.json());assert.equal(config.passwordMinLength,6);assert.equal(config.sixDigitDemoPasswords,true);
 await app.stop();app=null;delete env.SWAGAT_LOCAL_DEMO_PASSWORDS;
 app=await startApplication({pool:db,env});base='http://127.0.0.1:'+app.server.address().port;
 assert.equal((await post('/auth/login',input)).status,400);
 config=await fetch(base+'/auth/config').then(r=>r.json());assert.equal(config.passwordMinLength,12);assert.equal(config.sixDigitDemoPasswords,false);
});

test('fresh account deployment rejects a missing supervisor bootstrap code before listening',{skip:!process.env.TEST_DATABASE_URL},async t=>{
 const {postgresEnvironment}=await import('./support/postgres-environment.mjs');
 const {db}=await postgresEnvironment(t);
 const env={PORT:'0',HOST:'127.0.0.1',APP_ORIGIN:'http://127.0.0.1:0',ALLOW_INSECURE_LOCALHOST:'true'};
 await assert.rejects(startApplication({pool:db,env}),/SUPERVISOR_SETUP_CODE.*first supervisor/);
 assert.equal(db.listenerCount('error'),0);
 assert.equal((await db.query('SELECT count(*)::int AS count FROM swagat_accounts')).rows[0].count,0);
});
test('deployed accounts use the Care database, enforce roles, and preserve sessions and bookings across restart',{skip:!process.env.TEST_DATABASE_URL},async t=>{
 const admin=new Pool({connectionString:process.env.TEST_DATABASE_URL});const schema='accounts_test_'+randomUUID().replaceAll('-','');await admin.query('CREATE SCHEMA '+schema);const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL,options:'-c search_path='+schema});
 const origin='http://127.0.0.1:0',setupCode=randomUUID()+randomUUID(),env={PORT:'0',HOST:'127.0.0.1',APP_ORIGIN:origin,ALLOW_INSECURE_LOCALHOST:'true',SUPERVISOR_SETUP_CODE:setupCode,SWAGAT_EXOTEL_HANDOFF_TOKEN:randomUUID()+randomUUID(),SWAGAT_EXOTEL_NURSE_ID:'NUR001'};let app;
 t.after(async()=>{await app?.stop();await pool.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();});
 const start=async()=>{app=await startApplication({pool,env,clock:()=>Date.parse('2026-12-27T00:00:00Z')});return 'http://127.0.0.1:'+app.server.address().port;};let base=await start();
 async function call(path,{body,session,csrf=true,method=body?'POST':'GET',headers={}}={}){const response=await fetch(base+path,{method,headers:{...(body?{'content-type':'application/json',origin}:{}),...(session?{cookie:session.cookie,...(csrf?{'x-csrf-token':session.csrfToken}:{})}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();return {status:response.status,data:result,cookie:response.headers.get('set-cookie')?.split(';')[0],csrfToken:result.csrfToken};}
 const password='Deployment Test Password 42!';
 assert.equal((await call('/auth/supervisor/register',{body:{name:'Wrong',email:'wrong@example.test',password,setupCode:'incorrect'}})).status,403);
 const supervisor=await call('/auth/supervisor/register',{body:{name:'Supervisor',email:'supervisor@example.test',password,setupCode}});assert.equal(supervisor.status,201);assert(supervisor.cookie);assert(!('token' in supervisor.data));
 assert.equal((await call('/auth/supervisor/register',{body:{name:'Second',email:'second@example.test',password,setupCode}})).status,403);
 const hospital=await call('/v1/staff/hospital',{session:supervisor});assert.equal(hospital.status,200);assert.equal(hospital.data.doctors.length,16);assert.equal(hospital.data.slots.length,3162);
 const patient=await call('/auth/patient/register',{body:{name:'New Patient',mobile:'+12025559871',dateOfBirth:'1994-02-01',gender:'undisclosed'}});assert.equal(patient.status,201);assert.match(patient.data.user.patientId,/^\d+$/);assert.equal(patient.data.user.passwordChangeRequired,true);assert.equal((await call('/patient-api/appointments',{session:patient})).status,403);assert.equal((await call('/auth/password',{session:patient,body:{currentPassword:'wrong',newPassword:password}})).status,401);const changed=await call('/auth/password',{session:patient,body:{currentPassword:'123456',newPassword:password}});assert.equal(changed.status,200);assert.equal(changed.data.user.passwordChangeRequired,false);
 assert.equal((await call('/v1/staff/hospital',{session:patient})).status,403);assert.equal((await call('/v1/staff/hospital',{headers:{authorization:'Bearer mock-supervisor'}})).status,401);
 assert.equal((await call('/patient-api/appointments')).status,401);assert.equal((await call('/v1/verification/challenges',{body:{patientId:'200001'}})).status,403);
 const slots=await call('/patient-api/slots?doctorId='+hospital.data.doctors[0].doctorId,{session:patient});assert.equal(slots.status,200);assert(slots.data.length);
 const input={slotId:slots.data[0].slotId,confirmedByPatient:true};
 assert.equal((await call('/patient-api/appointments',{session:patient,body:input,csrf:false,headers:{'idempotency-key':randomUUID()}})).status,403);
 const booking=await call('/patient-api/appointments',{session:patient,body:input,headers:{'idempotency-key':randomUUID()}});assert.equal(booking.status,201);
 const replacement=slots.data[1];assert(replacement);
 const moveKey=randomUUID(),movePath='/patient-api/appointments/'+booking.data.appointmentId+'/reschedule';
 const differentDoctor=await call('/patient-api/slots?doctorId='+hospital.data.doctors[1].doctorId,{session:patient});assert(differentDoctor.data.length);
 const rejectedMove=await call(movePath,{session:patient,body:{slotId:differentDoctor.data[0].slotId,confirmedByPatient:true},headers:{'idempotency-key':randomUUID()}});assert.equal(rejectedMove.status,409);assert.equal(rejectedMove.data.code,'DOCTOR_MISMATCH');
 assert.equal((await call('/patient-api/appointments/'+booking.data.appointmentId,{session:patient})).data.slotId,input.slotId);
 assert.equal((await pool.query("SELECT 1 FROM swagat_events WHERE payload->>'appointmentId'=$1 AND payload->>'type'='appointment.rescheduled'",[booking.data.appointmentId])).rowCount,0);
 const moved=await call(movePath,{session:patient,body:{slotId:replacement.slotId,confirmedByPatient:true},headers:{'idempotency-key':moveKey}});assert.equal(moved.status,200);assert.equal(moved.data.appointmentId,booking.data.appointmentId);assert.equal(moved.data.slotId,replacement.slotId);
 const retried=await call(movePath,{session:patient,body:{slotId:replacement.slotId,confirmedByPatient:true},headers:{'idempotency-key':moveKey}});assert.deepEqual(retried.data,moved.data);
 const availableAgain=await call('/patient-api/slots?doctorId='+hospital.data.doctors[0].doctorId,{session:patient});assert(availableAgain.data.some(slot=>slot.slotId===input.slotId));
 const moveEvents=await pool.query("SELECT 1 FROM swagat_events WHERE payload->>'appointmentId'=$1 AND payload->>'type'='appointment.rescheduled'",[booking.data.appointmentId]);assert.equal(moveEvents.rowCount,1);
 const others=await call('/auth/patient/register',{body:{name:'Other Patient',mobile:'+12025559872',dateOfBirth:'1992-03-04',gender:'undisclosed'}});assert.equal(others.status,201);assert.equal((await call('/auth/password',{session:others,body:{currentPassword:'123456',newPassword:password}})).status,200);assert.equal((await call('/patient-api/appointments/'+booking.data.appointmentId,{session:others})).status,404);
 assert.equal((await call('/patient-api/appointments',{session:others,body:input,headers:{'idempotency-key':randomUUID()}})).status,201);
 assert.equal((await call(movePath,{session:patient,body:input,headers:{'idempotency-key':randomUUID()}})).status,409);
 assert.equal((await call('/patient-api/appointments/'+booking.data.appointmentId,{session:patient})).data.slotId,replacement.slotId);
 assert.equal((await call(movePath,{session:others,body:input,headers:{'idempotency-key':randomUUID()}})).status,404);
 const invite=await call('/auth/invitations',{session:supervisor,body:{role:'triage',email:'nurse@example.test',staffId:hospital.data.nurses[0].staffId}});assert.equal(invite.status,201);
 const nurse=await call('/auth/triage/register',{body:{name:'Nurse',email:'nurse@example.test',password,invitation:invite.data.invitation}});assert.equal(nurse.status,201);assert.equal((await call('/v1/staff/hospital',{session:nurse})).status,403);assert.equal((await call('/v1/escalations',{session:nurse})).status,200);
 const phoneHeaders={'x-swagat-handoff':env.SWAGAT_EXOTEL_HANDOFF_TOKEN};
 const phoneCase={callId:'test-exotel-call-1',priority:'ROUTINE'};
 assert.equal((await call('/exotel-handoff/status')).status,403);
 assert.deepEqual((await call('/exotel-handoff/status',{headers:phoneHeaders})).data,{enabled:true});
 assert.equal((await call('/exotel-handoff/request',{body:phoneCase,session:patient})).status,403);
 const queued=await call('/exotel-handoff/request',{body:phoneCase,headers:phoneHeaders});
 assert.equal(queued.status,201);
 const urgent=await call('/exotel-handoff/request',{body:{...phoneCase,priority:'EMERGENCY'},headers:phoneHeaders});
 assert.deepEqual(queued.data,urgent.data);
 const {caseId}=urgent.data;
 const supervisorCases=await call('/v1/escalations',{session:supervisor});
 const callerCases=supervisorCases.data.filter(item=>item.caseId===caseId);
 assert.equal(callerCases.length,1);
 assert.equal(callerCases[0].priority,'EMERGENCY');
 assert.match(callerCases[0].callId,/^exotel:/);
 const assignment={session:supervisor,body:{assigneeId:hospital.data.nurses[0].staffId}};
 assert.equal((await call('/v1/escalations/'+caseId+'/assign',assignment)).data.code,'EXOTEL_NURSE_UNAVAILABLE');
 assert.equal((await call('/exotel-handoff/availability',{session:nurse,body:{available:true},csrf:false})).status,403);
 assert.equal((await call('/exotel-handoff/availability',{session:nurse,body:{available:true}})).status,200);
 assert.deepEqual((await call('/exotel-handoff/availability',{session:supervisor})).data.available,['NUR001']);
 assert.equal((await call('/v1/escalations/'+caseId+'/assign',{session:supervisor,body:{assigneeId:hospital.data.nurses[0].staffId}})).status,200);
 const check=callId=>call('/exotel-handoff/check',{body:{callId,caseId},headers:phoneHeaders}).then(result=>result.data.accepted);
 assert.equal(await check(phoneCase.callId),false);
 assert.equal((await call('/v1/escalations/'+caseId,{session:nurse,method:'PATCH',body:{status:'ACCEPTED'}})).status,200);
 assert.equal(await check(phoneCase.callId),true);
 assert.equal(await check('another-call'),false);
 await call('/exotel-handoff/availability',{session:nurse,body:{available:false}});
 assert.equal(await check(phoneCase.callId),false);
 assert.deepEqual((await call('/exotel-handoff/availability',{session:supervisor})).data.available,[]);
 await call('/exotel-handoff/availability',{session:nurse,body:{available:true}});
 await pool.query("UPDATE swagat_escalations SET requested_at=now()-interval '61 seconds' WHERE case_id=$1",[caseId]);
 assert.equal(await check(phoneCase.callId),false);
 assert.equal((await call('/exotel-handoff/missed',{body:{callId:phoneCase.callId},headers:phoneHeaders})).status,200);
 assert.match((await call('/v1/escalations',{session:supervisor})).data.find(item=>item.caseId===caseId).summary,/did not answer/);
 const retry=await call('/auth/triage/register',{body:{name:'Nurse',email:'nurse@example.test',password,invitation:invite.data.invitation}});assert.equal(retry.status,403);
 const issued=await call('/auth/patients/issue',{session:supervisor,body:{patientId:hospital.data.patients[0].patientId}});assert.equal(issued.status,201);assert.equal(issued.data.initialPassword,'123456');assert.equal((await call('/auth/patients/issue',{session:supervisor,body:{patientId:hospital.data.patients[0].patientId}})).status,409);const linked=await call('/auth/login',{body:{patientId:issued.data.patientId,password:'123456',role:'patient'}});assert.equal(linked.status,200);assert.equal(linked.data.user.passwordChangeRequired,true);assert.equal((await call('/patient-api/appointments',{session:linked})).status,403);assert.equal((await call('/auth/password',{session:linked,body:{currentPassword:'123456',newPassword:password}})).status,200);
 const validate=await call('/v1/staff/schedule/validate',{session:supervisor,body:{csv:hospital.data.csv}});assert.equal(validate.status,200);assert.equal(validate.data.changedSlots,0);
 const hashes=await pool.query('SELECT password_hash FROM swagat_accounts');assert(hashes.rows.every(row=>row.password_hash.startsWith('scrypt$')&&!row.password_hash.includes(password)));
 await app.stop();app=null;delete env.SUPERVISOR_SETUP_CODE;base=await start();assert.equal((await call('/auth/config')).data.firstSupervisorSetupAvailable,false);assert.equal((await call('/auth/me',{session:patient})).status,200);const persisted=await call('/patient-api/appointments',{session:patient});assert(persisted.data.some(a=>a.appointmentId===booking.data.appointmentId));
 assert.equal((await call('/auth/logout',{session:patient,body:{}})).status,200);assert.equal((await call('/auth/me',{session:patient})).status,401);
 assert.equal((await call('/auth/login',{body:{email:'patient@example.test',password,role:'patient'}})).status,400);assert.equal((await call('/auth/login',{body:{patientId:patient.data.user.patientId,password:'123456',role:'patient'}})).status,401);assert.equal((await call('/auth/login',{body:{patientId:patient.data.user.patientId,password:'Wrong Password 42!',role:'patient'}})).status,401);assert.equal((await call('/auth/login',{body:{patientId:patient.data.user.patientId,password,role:'patient'}})).status,200);
 for(let i=0;i<9;i++){const result=await call('/auth/login',{body:{patientId:'999999',password,role:'patient'}});if(i===8)assert.equal(result.status,429);}
 const calling=await call('/calling-config');assert.equal(calling.data.phone.available,true);assert.equal(calling.data.phone.dial,'tel:08040270332');assert.equal(calling.data.browser.available,false);
});
