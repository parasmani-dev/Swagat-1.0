import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {careServer} from './support/care-test-client.mjs';
import {buildCareDataset,parseCsv,toCsv} from '../apps/api/hospital/care-dataset.mjs';
import {createWebServer} from '../apps/web/server.mjs';

test('Care roster is separate, complete and preserves directory and night spillover',()=>{
 const fixture=buildCareDataset();assert.equal(fixture.doctors.length,16);assert.equal(fixture.sourceRows.length,3162);assert.equal(fixture.directory.length,26);assert.equal(fixture.sourceRows.filter(r=>r.date==='2027-01-13').length,36);
 assert.equal(new Set(fixture.sourceRows.map(r=>r.slot_id)).size,3162);assert.equal(fixture.scenarios.length,0);assert.equal(fixture.patients.length,6);assert.ok(fixture.patients.every(p=>Number(p.patientId)>=200001&&!/Kavya|Arjun|Demo/.test(p.name)));
 assert.equal(fixture.directory.find(d=>d.location_id==='LOC-001').shift_hours,'');assert.equal(fixture.directory.find(d=>d.location_id==='LOC-001').capacity_or_beds,'180 vehicles + sterile bays');
 assert.deepEqual(parseCsv(toCsv([{id:'a',name:'Name, with "quotes"'}])),[{id:'a',name:'Name, with "quotes"'}]);assert.throws(()=>parseCsv('a,a\n1,2'),/duplicate/i);
});
test('Care API offers Sunday exceptions, breaks and last-night spillover correctly',async t=>{
 const api=await careServer(t);assert.equal((await api.request('/directory/doctors')).data.length,16);
 const night=(await api.request('/slots?doctorId=DOC-013')).data;assert.equal(night.filter(s=>s.startsAt.startsWith('2027-01-13')).length,18);assert.ok(night.some(s=>s.startsAt==='2027-01-02T23:30:00+05:30'));
 const cardio=(await api.request('/slots?doctorId=DOC-003')).data;assert.ok(cardio.length);assert.ok(!cardio.some(s=>s.startsAt.startsWith('2027-01-03')));assert.ok(!cardio.some(s=>s.startsAt.slice(11,16)==='10:30'));
 const emergency=(await api.request('/directory/emergency')).data;assert.match(emergency.location,/Emergency & Trauma Bay/);assert.equal(emergency.operatingHours,'24/7');
 const challenge=(await api.request('/verification/challenges',{body:{patientId:'200001'}})).data;
 const patient=(await api.request('/verification/confirm',{body:{...challenge,code:'123456'}})).data;
 assert.equal((await api.request('/appointments',{token:patient.accessToken,key:'no-emergency-booking',body:{slotId:night[0].slotId,confirmedByPatient:true}})).status,409);
 const general=(await api.request('/slots?doctorId=DOC-001')).data;assert.ok(general.some(s=>s.startsAt.startsWith('2027-01-03')));
 const fixture=buildCareDataset();
 const roster=new Map(fixture.sourceRows.map(row=>[row.slot_id,row]));
 assert.ok(general.every(slot=>roster.get(slot.slotId)?.start_iso===slot.startsAt));
 const locations=(await api.request('/directory/locations')).data;
 assert.equal(locations.length,26);
 assert.deepEqual(locations.find(location=>location.departmentId==='radiology'),{
   departmentId:'radiology',name:'Radiology & Imaging Center',floor:'First Floor',wing:'South Wing',
 });
 const registered=await api.request('/patients',{body:{name:'New Fictional Patient',dateOfBirth:'1990-01-01',gender:'undisclosed',mobile:'+12025550190'}});assert.equal(registered.status,201);assert.equal(registered.data.patientId,'200007');
});
test('new operations dashboard is served separately and proxy preserves API authorization',async t=>{
 const api=await careServer(t);const web=createWebServer({apiOrigin:api.origin});web.listen(0,'127.0.0.1');await once(web,'listening');t.after(()=>new Promise(resolve=>web.close(resolve)));
 const origin=`http://127.0.0.1:${web.address().port}`;const page=await fetch(origin+'/hospital');assert.equal(page.status,200);const html=await page.text();assert.match(html,/Validate &amp; Sync/);assert.match(html,/Swagat Care Hospital/);assert.doesNotMatch(html,/Kavya|Apollo|amyTK/);
 assert.equal((await fetch(origin+'/hospital.js')).status,200);
 const doctors=await fetch(origin+'/v1/directory/doctors');assert.equal(doctors.status,200);
 assert.deepEqual(await doctors.json(),(await api.request('/directory/doctors')).data);
 assert.equal((await fetch(origin+'/v1/staff/hospital')).status,401);
 const authorized=await fetch(origin+'/v1/staff/hospital',{headers:{authorization:'Bearer mock-supervisor'}});
 const direct=await api.request('/staff/hospital',{token:'mock-supervisor'});
 assert.notEqual(direct.status,401);assert.notEqual(direct.status,403);
 assert.equal(authorized.status,direct.status);assert.deepEqual(await authorized.json(),direct.data);
});
