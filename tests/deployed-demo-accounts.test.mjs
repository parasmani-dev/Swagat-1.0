import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {startApplication} from '../apps/web/application-server.mjs';
import {DEMO_ACCOUNTS,DEMO_PASSWORD} from '../apps/api/persistence/demo-account-definitions.mjs';
import {provisionDemoAccounts} from '../apps/api/persistence/demo-accounts.mjs';
process.env.SWAGAT_HOSPITAL_DATASET='care';

test('production demo accounts provision once, enforce roles and persist through restart',{skip:!process.env.TEST_DATABASE_URL},async t=>{
 const {postgresEnvironment}=await import('./support/postgres-environment.mjs');const {db}=await postgresEnvironment(t);
 const env={PORT:'0',HOST:'127.0.0.1',APP_ORIGIN:'https://demo.example',NODE_ENV:'production',SWAGAT_DEMO_ACCOUNTS:'true',SWAGAT_DEMO_CLOCK:'2026-12-27T00:00:00Z'};
 let app,base;const start=async()=>{app=await startApplication({pool:db,env});base='http://127.0.0.1:'+app.server.address().port;};t.after(()=>app?.stop());await start();
 async function call(path,{body,session,headers={}}={}){const response=await fetch(base+path,{method:body?'POST':'GET',headers:{...(body?{origin:env.APP_ORIGIN,'content-type':'application/json'}:{}),...(session?{cookie:session.cookie,'x-csrf-token':session.csrfToken}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});const data=await response.json();return {status:response.status,data,cookie:response.headers.get('set-cookie')?.split(';')[0],csrfToken:data.csrfToken,cookieHeader:response.headers.get('set-cookie')};}
 const config=(await call('/auth/config')).data;assert.equal(config.demoAccountsEnabled,true);assert.equal(config.passwordMinLength,12);assert.equal(config.loginPasswordMinLength,6);assert.equal(config.firstSupervisorSetupAvailable,false);
 const sessions=[];
 for(const target of DEMO_ACCOUNTS){
  const session=await call('/auth/login',{body:{...(target.role==='patient'?{patientId:target.patientId}:{email:target.email}),password:DEMO_PASSWORD,role:target.role}});assert.equal(session.status,200,target.email);assert.match(session.cookieHeader,/; Secure/);assert.match(session.cookieHeader,/HttpOnly/);assert.equal(session.data.user.role,target.role);
  if(target.patientId)assert.equal(session.data.user.patientId,target.patientId);
  if(target.staffId)assert.equal(session.data.user.staffId,target.staffId);
  assert.equal((await call(target.role==='patient'?'/patient-api/appointments':target.role==='triage'?'/v1/escalations':'/v1/staff/hospital',{session})).status,200);
  if(target.role!=='supervisor')assert.equal((await call('/v1/staff/hospital',{session})).status,403);
  sessions.push(session);
 }
 assert.equal((await call('/auth/patient/register',{body:{name:'Another user',email:'new@example.test',password:DEMO_PASSWORD}})).status,400);
 assert.equal((await call('/auth/login',{body:{email:'other@example.test',password:DEMO_PASSWORD,role:'patient'}})).status,400);
 const patient=sessions[2],otherPatient=sessions[3];
 const teammate=await call('/auth/login',{body:{email:DEMO_ACCOUNTS[0].email,password:DEMO_PASSWORD,role:'supervisor'}});
 assert.equal(teammate.status,200);assert.equal((await call('/auth/logout',{session:sessions[0],body:{}})).status,200);assert.equal((await call('/auth/me',{session:teammate})).status,200);
 const slots=(await call('/patient-api/slots?doctorId=DOC-001',{session:patient})).data;
 const booking=await call('/patient-api/appointments',{session:patient,headers:{'idempotency-key':randomUUID()},body:{slotId:slots[0].slotId,confirmedByPatient:true}});assert.equal(booking.status,201);
 assert.equal((await call('/patient-api/appointments/'+booking.data.appointmentId,{session:otherPatient})).status,404);
 const snapshot=(await db.query('SELECT account_id,email,password_hash,patient_id,staff_id FROM swagat_accounts ORDER BY email')).rows;assert.equal(snapshot.length,7);assert.equal(new Set(snapshot.map(r=>r.password_hash)).size,7);assert(snapshot.every(r=>r.password_hash.startsWith('scrypt$')));
 // Adopt the existing matching localhost accounts without resetting them.
 await db.query('UPDATE swagat_accounts SET is_demo=false');
 await Promise.all([provisionDemoAccounts(db),provisionDemoAccounts(db)]);
 assert.equal((await db.query('SELECT 1 FROM swagat_accounts WHERE NOT is_demo')).rowCount,0);
 assert.deepEqual((await db.query('SELECT account_id,email,password_hash,patient_id,staff_id FROM swagat_accounts ORDER BY email')).rows,snapshot);
 await app.stop();app=null;await start();
 assert.equal((await call('/auth/me',{session:patient})).status,200);assert.equal((await call('/patient-api/appointments/'+booking.data.appointmentId,{session:patient})).data.slotId,slots[0].slotId);
 assert.deepEqual((await db.query('SELECT account_id,email,password_hash,patient_id,staff_id FROM swagat_accounts ORDER BY email')).rows,snapshot);
 await app.stop();app=null;env.SWAGAT_DEMO_ACCOUNTS='false';env.SUPERVISOR_SETUP_CODE=randomUUID()+randomUUID();await start();
 assert.equal((await call('/auth/me',{session:patient})).status,401);
 assert.equal((await call('/auth/login',{body:{email:DEMO_ACCOUNTS[0].email,password:DEMO_PASSWORD,role:'supervisor'}})).status,400);
 assert.equal((await call('/auth/config')).data.firstSupervisorSetupAvailable,true);
 assert.equal((await call('/auth/supervisor/register',{body:{email:'real-supervisor@example.test',name:'Independent Supervisor',password:'Independent Password 42!',setupCode:env.SUPERVISOR_SETUP_CODE}})).status,201);
});

test('demo provisioning refuses conflicting accounts without overwriting data',{skip:!process.env.TEST_DATABASE_URL},async t=>{
 const {postgresEnvironment}=await import('./support/postgres-environment.mjs');const {db}=await postgresEnvironment(t);
 const env={PORT:'0',HOST:'127.0.0.1',APP_ORIGIN:'http://127.0.0.1:0',ALLOW_INSECURE_LOCALHOST:'true',SUPERVISOR_SETUP_CODE:randomUUID()+randomUUID()};let app=await startApplication({pool:db,env});t.after(()=>app?.stop());
 await app.accounts.register({name:'Independent Supervisor',email:DEMO_ACCOUNTS[0].email,password:'Existing Strong Password 42!',setupCode:env.SUPERVISOR_SETUP_CODE},'supervisor','fixture');
 const snapshot=(await db.query('SELECT * FROM swagat_accounts')).rows;await app.stop();app=null;
 await assert.rejects(startApplication({pool:db,env:{...env,SWAGAT_DEMO_ACCOUNTS:'true'}}),/conflicts with an existing account/);
 assert.deepEqual((await db.query('SELECT * FROM swagat_accounts')).rows,snapshot);
});
