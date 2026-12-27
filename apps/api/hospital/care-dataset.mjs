import { readFileSync } from 'node:fs';

export function parseCsv(text) {
  const rows=[]; let row=[], cell='', quoted=false;
  text=text.replace(/^\uFEFF/,'');
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else if(quoted||!cell)quoted=!quoted;else throw new Error('Malformed CSV quote.');}
    else if(!quoted&&c===','){row.push(cell);cell='';}
    else if(!quoted&&(c==='\n'||c==='\r')){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(Boolean))rows.push(row);row=[];cell='';}
    else cell+=c;
  }
  if(quoted)throw new Error('Unclosed CSV quote.');row.push(cell);if(row.some(Boolean))rows.push(row);
  const headers=rows.shift()?.map(c=>c.trim());
  if(!headers?.length||headers.some(c=>!c)||new Set(headers).size!==headers.length)throw new Error('Missing or duplicate CSV headers.');
  return rows.map((r,i)=>{if(r.length!==headers.length)throw new Error(`CSV row ${i+2} has the wrong column count.`);return Object.fromEntries(headers.map((h,j)=>[h,r[j].trim()]));});
}
export function toCsv(rows){const headers=Object.keys(rows[0]??{});const quote=v=>'"'+String(v??'').replaceAll('"','""')+'"';return [headers,...rows.map(r=>headers.map(h=>r[h]))].map(row=>row.map(quote).join(',')).join('\r\n')+'\r\n';}
export const localDate=iso=>new Date(Date.parse(iso)+330*60000).toISOString().slice(0,10);
export function buildCareDataset(){
  const sourceRows=parseCsv(readFileSync(new URL('../../../fixtures/doctor-availability.csv',import.meta.url),'utf8'));
  const directory=parseCsv(readFileSync(new URL('../../../fixtures/hospital-directory.csv',import.meta.url),'utf8'));
  const seen=new Set();
  for(const row of sourceRows){
    if(seen.has(row.slot_id)||row.slot_id!==`${row.doctor_id}-${row.date}-${row.start_time.replace(':','')}`||row.timezone!=='Asia/Kolkata'||row.duration_minutes!=='30'||Date.parse(row.end_iso)-Date.parse(row.start_iso)!==1800000||localDate(row.start_iso)!==row.date)throw new Error('Invalid canonical roster slot: '+row.slot_id);
    seen.add(row.slot_id);
  }
  if(sourceRows.length!==3162||directory.length!==26)throw new Error('Incomplete Swagat Care roster/directory.');
  const departments=[...new Map(sourceRows.map(r=>[r.department_slug,{departmentId:r.department_slug,name:r.department_name.replace(/ \((Night|Day)\)/,''),active:true,location:directory.find(d=>d.department_slug===r.department_slug)?.floor_label??''}])).values()];
  const doctors=[...new Map(sourceRows.map(r=>[r.doctor_id,{doctorId:r.doctor_id,departmentId:r.department_slug,name:r.doctor_name,designation:r.department_slug==='radiology'?'Radiologist':'Consultant',active:true,serviceIds:[r.department_slug==='radiology'?'scan':'review']}])).values()];
  const allSlots=sourceRows.map(r=>({slotId:r.slot_id,doctorId:r.doctor_id,departmentId:r.department_slug,serviceId:r.department_slug==='radiology'?'scan':'review',startsAt:r.start_iso,endsAt:r.end_iso,status:r.is_available==='TRUE'?'AVAILABLE':'BLOCKED'}));
  const doctorSessions=[];const doctorWorkingHours=[];
  for(const doctor of doctors){
    const days=new Map();for(const slot of allSlots.filter(s=>s.doctorId===doctor.doctorId)){const day=localDate(slot.startsAt);if(!days.has(day))days.set(day,[]);days.get(day).push(slot);}
    const weekly=new Map();
    for(const [date,slots]of days){
      slots.sort((a,b)=>Date.parse(a.startsAt)-Date.parse(b.startsAt));
      const segments=[];for(const slot of slots){const last=segments.at(-1);if(last&&Date.parse(last.endsAt)===Date.parse(slot.startsAt)){last.endsAt=slot.endsAt;last.slotIds.push(slot.slotId);}else segments.push({startsAt:slot.startsAt,endsAt:slot.endsAt,slotIds:[slot.slotId]});}
      const weekday=new Date(date+'T12:00:00Z').getUTCDay()||7;
      if(!weekly.has(weekday))weekly.set(weekday,new Map());
      for(const [i,segment]of segments.entries()){
        doctorSessions.push({...segment,sessionId:`CARE-${doctor.doctorId}-${date}-${i}`,doctorId:doctor.doctorId,departmentId:doctor.departmentId,serviceIds:doctor.serviceIds,status:'SCHEDULED'});
        const start=segment.startsAt.slice(11,16),end=localDate(segment.endsAt)!==date?'24:00':segment.endsAt.slice(11,16);weekly.get(weekday).set(start+'-'+end,{start,end});
      }
    }
    doctorWorkingHours.push({doctorId:doctor.doctorId,timeZone:'Asia/Kolkata',effectiveFrom:'2026-12-28',effectiveThrough:'2027-01-13',weeklyHours:[...weekly].map(([weekday,windows])=>({weekday,windows:[...windows.values()]}))});
  }
  const names=['Neel Shah','Ira Patel','Aarav Sen','Tara Kapoor','Rehan Bose','Mira Dutta'];
  const patients=names.map((name,i)=>({patientId:String(200001+i),name,dateOfBirth:`199${i}-02-15`,gender:'undisclosed',mobile:`+120255501${71+i}`,departmentId:'general-medicine',historyReference:`CARE-HISTORY-${i+1}`,whatsappOptIn:false}));
  const coverageDepartmentIds=departments.map(d=>d.departmentId);
  const staff=[{staffId:'CARE-RECEPTION-01',name:'Sana Thomas',role:'reception',token:'mock-reception'},{staffId:'CARE-SUPERVISOR-01',name:'Dev Malhotra',role:'supervisor',token:'mock-supervisor'},{staffId:'NUR001',name:'Nisha Pillai',role:'triage',token:'mock-triage'},{staffId:'CARE-NURSE-02',name:'Kiran Sood',role:'triage',token:'mock-triage-backup'}].map(s=>({...s,departmentId:'general-medicine',active:true,coverageDepartmentIds}));
  return {hospital:{name:'Swagat Care Hospital',fictional:true,timezone:'Asia/Kolkata',profile:'care'},sourceRows,directory,departments,doctors,staff,patients,
    slots:allSlots.filter(s=>s.serviceId!=='scan'),diagnosticSlots:allSlots,doctorSessions,doctorWorkingHours,doctorLeave:[],scenarios:[],
    resources:doctors.map(d=>({resourceId:d.doctorId,doctorId:d.doctorId,departmentId:d.departmentId,serviceId:d.serviceIds[0],name:d.name,capacity:1})),
    services:[{serviceId:'scan',departmentId:'radiology',name:'Ordered radiology scan',kind:'SCAN',durationMinutes:30,active:true},{serviceId:'review',departmentId:'general-medicine',name:'Doctor review',kind:'REVIEW',durationMinutes:30,active:true}],
    patientHistories:patients.map(p=>({patientId:p.patientId,historyReference:p.historyReference,departmentId:p.departmentId,encounterIds:[],allergyStatus:'NOT_RECORDED',ongoingConditions:[],communicationPreference:{language:'en',whatsappOptIn:false}})),
    diagnosticOrders:patients.slice(0,2).map((p,i)=>({externalId:`CARE-SCAN-ORDER-${i+1}`,patientExternalId:p.patientId,serviceExternalId:'scan',relatedReviewServiceExternalId:'review',orderingDoctorExternalId:'DOC-001',status:'active',issuedAt:'2026-12-27T09:00:00+05:30',reportTurnaroundMinutes:120,reviewBufferMinutes:30}))};
}
