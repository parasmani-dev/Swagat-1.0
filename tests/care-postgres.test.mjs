import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {parseCsv,toCsv} from '../apps/api/hospital/care-dataset.mjs';
import {careServer} from './support/care-test-client.mjs';

test('Care PostgreSQL sync, independent API races, linked review and restart preserve reservations', {skip:!process.env.TEST_DATABASE_URL,timeout:90000}, async t=>{
 const {Pool}=await import('pg');const admin=new Pool({connectionString:process.env.TEST_DATABASE_URL});const schema='care_test_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA ${schema}`);
 // Teardown hooks run in registration order: stop children before schema cleanup.
 const cleanups=[];const scope={after:callback=>cleanups.push(callback)};const url=new URL(process.env.TEST_DATABASE_URL);url.searchParams.set('options','-c search_path='+schema);
 t.after(async()=>{for(const cleanup of cleanups.reverse())await cleanup();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();});
 const a=await careServer(scope,url.toString()),b=await careServer(scope,url.toString());
 const supervisor='mock-supervisor';
 async function ok(api,path,options){const result=await api.request(path,options);assert.ok(result.status>=200&&result.status<300,JSON.stringify(result));return result.data;}
 async function verify(api,patientId){const challenge=await ok(api,'/verification/challenges',{body:{patientId}});return (await ok(api,'/verification/confirm',{body:{challengeId:challenge.challengeId,code:'123456'}})).accessToken;}
 const patient=await verify(a,'200001');
 assert.equal((await a.request('/staff/hospital',{token:patient})).status,403);
 assert.equal((await a.request('/staff/hospital',{token:'mock-triage'})).status,403);
 let overview=await ok(a,'/staff/hospital',{token:supervisor});assert.equal(overview.slots.length,3162);assert.equal(overview.patients.length,6);assert.equal(overview.hospital.name,'Swagat Care Hospital');
 assert.deepEqual(overview.nurses.map(n=>n.name),['Nisha Pillai','Kiran Sood']);assert.ok(overview.nurses.every(n=>n.enabled&&n.dutyStatus==='NOT_CONFIGURED'));assert.doesNotMatch(JSON.stringify(overview.nurses),/token|mock-triage/);
 const firstCase=await ok(a,'/escalations',{token:'mock-service',body:{callId:'browser-voice-test-call',priority:'ROUTINE',summary:'Patient requests staff assistance',departmentId:'general-medicine'}});
 const secondCase=await ok(a,'/escalations',{token:'mock-service',body:{callId:'exotel-test-call',priority:'EMERGENCY',summary:'Urgent staff assistance requested',departmentId:'general-medicine'}});
 await ok(a,'/escalations/'+firstCase.caseId+'/assign',{token:supervisor,body:{assigneeId:'NUR001'}});await ok(a,'/escalations/'+secondCase.caseId+'/assign',{token:supervisor,body:{assigneeId:'CARE-NURSE-02'}});
 assert.deepEqual((await ok(b,'/escalations',{token:'mock-triage'})).map(item=>item.caseId),[firstCase.caseId]);assert.deepEqual((await ok(b,'/escalations',{token:'mock-triage-backup'})).map(item=>item.caseId),[secondCase.caseId]);
 assert.equal((await b.request('/escalations/'+firstCase.caseId,{token:'mock-triage-backup',method:'PATCH',body:{status:'ACCEPTED'}})).status,404);
 await ok(b,'/escalations/'+firstCase.caseId,{token:'mock-triage',method:'PATCH',body:{status:'ACCEPTED'}});await ok(b,'/escalations/'+secondCase.caseId,{token:'mock-triage-backup',method:'PATCH',body:{status:'ACCEPTED'}});
 assert.equal((await ok(a,'/escalations',{token:supervisor})).filter(item=>item.status==='ACCEPTED').length,2);
 const rows=parseCsv(overview.csv);const scan9=rows.find(r=>r.slot_id==='DOC-011-2026-12-28-0900');scan9.booking_status='booked';scan9.patient_id='200002';const consult9=rows.find(r=>r.slot_id==='DOC-001-2026-12-28-0900');consult9.booking_status='booked';consult9.patient_id='200003';
 let csv=toCsv(rows),preview=await ok(a,'/staff/schedule/validate',{token:supervisor,body:{csv}});
 assert.equal(preview.changedSlots,2);await ok(a,'/staff/schedule/sync',{token:supervisor,body:{csv,validationToken:preview.validationToken}});
 assert.equal((await b.request('/staff/schedule/sync',{token:supervisor,body:{csv,validationToken:preview.validationToken}})).status,409);
 assert.ok(!(await ok(b,'/slots?doctorId=DOC-001')).some(s=>s.slotId===consult9.slot_id));
 assert.ok((await ok(b,'/slots?doctorId=DOC-001')).some(s=>s.slotId==='DOC-001-2026-12-28-0930'));
 const order='/diagnostic-orders/CARE-SCAN-ORDER-1';assert.ok(!(await ok(b,order+'/slots',{token:patient})).some(s=>s.slotId===scan9.slot_id));
 const bad={scanSlotId:'DOC-011-2026-12-28-1000',reviewSlotId:'DOC-001-2026-12-28-1230',expectedReadyAt:'2026-12-28T12:30:00+05:30',confirmedByPatient:true};
 assert.equal((await a.request(order+'/book',{token:patient,key:randomUUID(),body:bad})).status,409);
 const booked=await ok(a,order+'/book',{token:patient,key:randomUUID(),body:{...bad,reviewSlotId:'DOC-001-2026-12-28-1400'}});assert.equal(booked.scan.status,'CONFIRMED');assert.equal(booked.review.status,'CONFIRMED');
 assert.equal((await b.request(order+'/book',{token:patient,key:randomUUID(),body:{...bad,reviewSlotId:'DOC-001-2026-12-28-1400'}})).data.code,'ORDER_ALREADY_BOOKED');
 const scanId=booked.scan.appointmentId;
 const delayed=await ok(a,order+'/report',{token:'mock-service',body:{status:'DELAYED',expectedReadyAt:'2026-12-28T15:00:00+05:30'}});assert.equal(delayed.reviewNeedsReschedule,true);
 const moved=await ok(b,order+'/review/reschedule',{token:patient,key:randomUUID(),body:{slotId:'DOC-002-2026-12-28-1600',confirmedByPatient:true,approvalId:delayed.reviewApproval.approvalId}});assert.equal(moved.scan.appointmentId,scanId);assert.equal(moved.scan.slotId,bad.scanSlotId);assert.equal(moved.review.slotId,'DOC-002-2026-12-28-1600');
 overview=await ok(a,'/staff/hospital',{token:supervisor});let edit=parseCsv(overview.csv);edit.find(r=>r.slot_id===bad.scanSlotId).booking_status='blocked';
 assert.equal((await a.request('/staff/schedule/validate',{token:supervisor,body:{csv:toCsv(edit)}})).data.code,'APP_RESERVATION');
 edit=parseCsv(overview.csv);edit[0].doctor_name='Edited identity';assert.equal((await a.request('/staff/schedule/validate',{token:supervisor,body:{csv:toCsv(edit)}})).data.code,'ROSTER_CHANGED');
 edit=parseCsv(overview.csv);edit.find(r=>r.slot_id==='DOC-001-2027-01-04-0900').booking_status='booked';edit.find(r=>r.slot_id==='DOC-001-2027-01-04-0900').patient_id='200004';csv=toCsv(edit);preview=await ok(a,'/staff/schedule/validate',{token:supervisor,body:{csv}});
 const other=await verify(b,'200005');
 const race=await Promise.all([a.request('/staff/schedule/sync',{token:supervisor,body:{csv,validationToken:preview.validationToken}}),b.request('/appointments',{token:other,key:randomUUID(),body:{slotId:'DOC-001-2027-01-04-0900',confirmedByPatient:true}})]);
 assert.equal(race.filter(r=>r.status>=200&&r.status<300).length,1);assert.equal(race.filter(r=>r.status===409).length,1);
 const restarted=await careServer(scope,url.toString());const restored=await ok(restarted,order,{token:patient});assert.equal(restored.scan.appointmentId,scanId);assert.equal(restored.scan.slotId,bad.scanSlotId);assert.equal(restored.review.slotId,'DOC-002-2026-12-28-1600');
 overview=await ok(restarted,'/staff/hospital',{token:supervisor});assert.equal(overview.slots.find(s=>s.slot_id===scan9.slot_id).booking_status,'booked');
 edit=parseCsv(overview.csv);edit.find(r=>r.slot_id===scan9.slot_id).booking_status='available';edit.find(r=>r.slot_id===scan9.slot_id).patient_id='';csv=toCsv(edit);preview=await ok(restarted,'/staff/schedule/validate',{token:supervisor,body:{csv}});await ok(restarted,'/staff/schedule/sync',{token:supervisor,body:{csv,validationToken:preview.validationToken}});
 assert.ok((await ok(a,order+'/slots',{token:patient})).every(s=>s.serviceId==='review'));
});
