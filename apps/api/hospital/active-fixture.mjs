import { readFileSync } from 'node:fs';
import { buildCareDataset } from './care-dataset.mjs';
const profile=process.env.SWAGAT_HOSPITAL_DATASET??'care';
if(!['care','legacy-test'].includes(profile))throw new Error('Unknown hospital dataset profile.');
export const activeFixture=profile==='care'?buildCareDataset():JSON.parse(readFileSync(new URL('../../../fixtures/hospital.json',import.meta.url),'utf8'));
if(profile==='legacy-test')activeFixture.sourceRows=[...new Map([...activeFixture.slots,...activeFixture.diagnosticSlots].map(s=>[s.slotId,s])).values()].map(s=>({slot_id:s.slotId,doctor_id:s.doctorId,doctor_name:activeFixture.doctors.find(d=>d.doctorId===s.doctorId)?.name??s.doctorId,department_slug:'legacy-test',date:s.startsAt.slice(0,10),start_iso:s.startsAt,end_iso:s.endsAt}));
