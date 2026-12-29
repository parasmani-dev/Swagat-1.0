import {renderDirectory,disclosure} from './portal-records.js';
import {createHandoffAlert} from './handoff-alert.js';
const notifyHandoffs=createHandoffAlert('OPEN','New triage request');
import {mountAccountAuth,installAccountManagement} from './account-auth.js';
let data=null,csv='',validationToken='',handoffs=[],exotelNurses=[];
const $=id=>document.getElementById(id),escape=text=>String(text??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const clock=iso=>new Date(iso).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit'});
function status(message){$('status').textContent=message;}
document.querySelector('header').append($('sign-out'));
async function api(path,body){const response=await fetch('/v1'+path,{method:body?'POST':'GET',headers:{...(window.swagatAccountMode?{}:{Authorization:'Bearer '+sessionStorage.getItem('swagat1.supervisor')}),...(window.swagatCsrf?{'x-csrf-token':window.swagatCsrf}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok)throw new Error(result.message??'Request failed.');return result;}
function nurseName(id){return data?.nurses?.find(n=>n.staffId===id)?.name??id??'Unassigned';}
function renderCallLifecycle(item) {
 if (item.callId.startsWith('exotel:')) return item.status==='OPEN'&&!exotelNurses.length?'<small>No Exotel nurse is available.</small>':'<small>Exotel call. Staff acceptance does not confirm a connection.</small>';
 if (!item.browserStartedAt) return '<small>Phone transfer outcome unavailable in this view.</small>';
 const events = [
  ['Browser call started', item.browserStartedAt], ['Staff requested', item.requestedAt],
  ['Nurse assigned', item.assignedAt], ['Nurse accepted case', item.acceptedAt],
  ['Case resolved', item.resolvedAt], ['Browser call ended', item.browserEndedAt],
 ].filter(([, at]) => at).sort((a, b) => Date.parse(a[1]) - Date.parse(b[1]));
 const timestamp = at => new Date(at).toLocaleString('en-IN', {timeZone: 'Asia/Kolkata'});
 return '<p>Browser handoff only. Staff follow-up is through the case queue.</p><ol>' +
  events.map(([label, at]) => `<li>${label} · ${escape(timestamp(at))} IST</li>`).join('') +
  '</ol>' + (item.browserEndedAt ? '' : '<small>Browser call end has yet to be recorded.</small>');
}
function renderHandoffs(){
 const expanded=new Set([...document.querySelectorAll('[data-handoff-details][open]')].map(node=>node.dataset.handoffDetails));
 const choices=new Map(Array.from(document.querySelectorAll('[data-nurse-for]'),select=>[select.dataset.nurseFor,select.value]));
 $('call-metrics').innerHTML=['OPEN','ASSIGNED','ACCEPTED','RESOLVED'].map(state=>`<div class="metric"><span>${state==='OPEN'?'Awaiting assignment':state.toLowerCase()}</span><strong>${handoffs.filter(item=>item.status===state).length}</strong></div>`).join('');
 const visible=handoffs
  .filter(item=>!$('call-filter').value||item.status===$('call-filter').value)
  .sort((a,b)=>Number(b.priority==='EMERGENCY'&&b.status==='OPEN')-Number(a.priority==='EMERGENCY'&&a.status==='OPEN')||
   Number(b.priority==='SENSITIVE'&&b.status==='OPEN')-Number(a.priority==='SENSITIVE'&&a.status==='OPEN')||
   (Date.parse(b.requestedAt)||0)-(Date.parse(a.requestedAt)||0));
 $('handoff-list').innerHTML=visible.map(item=>`<article class="handoff-card"><div class="handoff-card-head"><div><small>HANDOFF REQUEST</small><h4>${escape(item.summary)}</h4></div><div class="handoff-badges"><span class="handoff-status" data-status="${escape(item.status)}">${escape(item.status==='OPEN'?'Awaiting assignment':item.status.toLowerCase())}</span><span class="badge ${item.priority==='EMERGENCY'?'urgent':'busy'}">${escape(item.priority)}</span></div></div><details class="care-disclosure" data-handoff-details="${escape(item.caseId)}" ${expanded.has(item.caseId)?'open':' '}><summary><span class="disclosure-copy"><strong>Handoff details</strong><small>Department, nurse, call reference &amp; timeline</small></span><span class="disclosure-chevron">+</span></summary><div class="disclosure-body"><div class="handoff-facts"><div><span>Department</span><strong>${escape(data?.departments?.find(d=>d.departmentId===item.departmentId)?.name??item.departmentId??'Unassigned')}</strong></div><div><span>Assigned nurse</span><strong>${escape(nurseName(item.assigneeId))}</strong></div><div><span>Call reference</span><code>${escape(item.callId)}</code></div></div>${item.status==='ACCEPTED'&&!item.browserStartedAt?'<p class="handoff-note">Staff accepted the case. Telephone connection unverified.</p>':''}<div class="handoff-lifecycle">${renderCallLifecycle(item)}</div></div></details>${item.status==='OPEN'?`<div class="handoff-action"><label>Assign nurse<select data-nurse-for="${escape(item.caseId)}">${(data?.nurses??[]).filter(n=>n.enabled&&(!item.callId.startsWith('exotel:')||exotelNurses.includes(n.staffId))&&(!item.departmentId||n.coverageDepartmentIds.includes(item.departmentId))).map(n=>`<option value="${escape(n.staffId)}">${escape(n.name)}</option>`).join('')}</select></label><button data-assign-case="${escape(item.caseId)}" ${item.callId.startsWith('exotel:')&&!exotelNurses.length?'disabled':''}>Assign request</button></div>`:''}</article>`).join('')||'<div class="empty-state"><h3>No matching handoffs</h3><p>Try another status, or wait for a new request to arrive.</p></div>';
 for(const select of document.querySelectorAll('[data-nurse-for]')){
   const previous=choices.get(select.dataset.nurseFor);
   if(previous&&Array.from(select.options).some(option=>option.value===previous))select.value=previous;
 }
 for(const button of document.querySelectorAll('[data-assign-case]'))button.onclick=safe(async()=>{const caseId=button.dataset.assignCase;const choice=[...document.querySelectorAll('[data-nurse-for]')].find(select=>select.dataset.nurseFor===caseId);if(!choice?.value)throw new Error('Select an enabled triage nurse.');button.disabled=true;try{await api('/escalations/'+encodeURIComponent(caseId)+'/assign',{assigneeId:choice.value});await refreshHandoffs();}finally{button.disabled=false;}});
 $('nurse-list').innerHTML=(data?.nurses??[]).map(n=>{const assigned=handoffs.filter(item=>item.assigneeId===n.staffId&&item.status==='ASSIGNED').length;const accepted=handoffs.filter(item=>item.assigneeId===n.staffId&&item.status==='ACCEPTED').length;const departments=n.coverageDepartmentIds.map(id=>data.departments.find(d=>d.departmentId===id)?.name??id).join(', ');return `<article class="entry"><div class="case-heading"><h3>${escape(n.name)}</h3><span class="badge">${n.enabled?'Account enabled':'Account disabled'}</span></div><small>${escape(n.staffId)} / Triage nurse</small><p>Awaiting acceptance: <strong>${assigned}</strong> / Accepted: <strong>${accepted}</strong></p><p>Coverage: ${escape(departments||'Not configured')}</p><small>Exotel: ${exotelNurses.includes(n.staffId)?'Available':'Unavailable'}</small></article>`;}).join('');
}
async function refreshHandoffs(){if(!data)return;const [cases,duty]=await Promise.all([api('/escalations'),fetch('/exotel-handoff/availability').then(response=>response.ok?response.json():null).catch(()=>null)]);handoffs=cases;exotelNurses=duty?.available??[];renderHandoffs();notifyHandoffs(handoffs);$('call-status').textContent='Last refreshed '+new Date().toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata'})+' IST. Showing recorded handoffs only.';}
function table(headers,rows){return '<table><thead><tr>'+headers.map(h=>'<th>'+escape(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(cell=>'<td>'+escape(cell)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';}
function roster(){if(!data)return;const rows=data.slots.filter(s=>s.date===$('date').value&&(!$('department').value||s.department_slug===$('department').value)&&(!$('doctor').value||s.doctor_id===$('doctor').value));const target=$('roster');
 target.replaceChildren();
 for(const [doctor,slots] of Object.entries(Object.groupBy(rows,row=>row.doctor_name))){
   const available=slots.filter(slot=>slot.booking_status==='available'&&!slot.application_status).length;
   const group=disclosure(doctor,slots.length+' slots');
   group.classList.add('roster-card');
   group.querySelector('summary').innerHTML='<span class="roster-eyebrow">'+escape(slots[0].department_name)+'</span><strong>'+escape(doctor)+'</strong><span class="roster-counts"><span>'+available+' available</span><span>'+(slots.length-available)+' reserved / blocked</span></span><small>'+slots.length+' slots | View schedule</small>';
   group.insertAdjacentHTML('beforeend',table(['Department','Time (IST)','Status'],slots.map(s=>[s.department_name,clock(s.start_iso)+'–'+clock(s.end_iso),s.application_status||s.booking_status])));
   target.append(group);
 }
 if(!rows.length)target.textContent='No slots match these filters.';
}
function reservations(){
 const target=$('reservation-list'), booked=new Map(data.reservations.map(r=>[r.slot_id,r]));
 const patients=new Map(data.patients.map(p=>[String(p.patientId),p.name]));
 target.replaceChildren();
 const rows=data.slots.filter(s=>booked.has(s.slot_id)||s.booking_status==='booked');
 for(const [doctor,slots] of Object.entries(Object.groupBy(rows,s=>s.doctor_name))){
   const records=slots.map(s=>{const app=booked.get(s.slot_id),id=String(app?.patient_id??s.patient_id);
     return [id,patients.get(id)||'Unknown',s.department_name,s.date,clock(s.start_iso),app?.status||'Allocated',app?.appointment_id||'Sheet'];});
   const count=new Set(records.map(r=>r[0])).size;
   const group=disclosure(doctor,count+' patients · '+slots.length+' reservations');
   group.insertAdjacentHTML('beforeend',table(['Patient ID','Name','Department','Date','Time (IST)','Status','Reference'],records));
   target.append(group);
 }
 if(!rows.length)target.textContent='No active reservations.';
}
function doctors(){if(!data)return;$('doctor').innerHTML='<option value="">All doctors</option>'+data.doctors.filter(d=>!$('department').value||d.departmentId===$('department').value).map(d=>`<option value="${escape(d.doctorId)}">${escape(d.name)}</option>`).join('');roster();}
function renderBookings(){
 const patients=new Map(data.patients.map(patient=>[patient.patientId,patient.name]));
 const time=value=>value ? new Date(value).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',
   day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit'}) : '—';
 const rows=(data.bookings??[]).map(booking=>[
   booking.patientId,patients.get(booking.patientId)??'—',
   [booking.doctorName,booking.doctorId].filter(Boolean).join(' · ')||'—',
   booking.department??'—',booking.kind,time(booking.startsAt),booking.status,time(booking.bookedAt),
 ]);
 $('bookings').innerHTML=rows.length ? table(
   ['Patient ID','Patient','Doctor','Department','Visit type','Appointment (IST)','Status','Booked (IST)'],rows
 ) : 'No Swagat appointments have been saved yet.';
}
function renderRecentBookings(){
 const target=$('events');
 const patients=new Map(data.patients.map(patient=>[String(patient.patientId),patient.name]));
 const reservations=new Map(data.reservations.map(booking=>[booking.appointment_id,booking]));
 const slots=new Map(data.slots.map(slot=>[slot.slot_id,slot]));
 const seen=new Set();
 const recent=data.events.filter(event=>{
  const id=event.payload.appointmentId;
  if(!id||!event.payload.type?.startsWith('appointment.')||seen.has(id))return false;
  seen.add(id);return true;
 }).slice(0,3);
 target.replaceChildren();
 if(!recent.length){target.innerHTML='<div class="empty-state"><h3>No recent bookings</h3><p>Appointment updates will appear here.</p></div>';return;}
 for(const event of recent){
  const {payload}=event;
  const reservation=reservations.get(payload.appointmentId);
  const slot=slots.get(reservation?.slot_id);
  const card=document.createElement('article');card.className='recent-booking';
  const header=document.createElement('div');header.className='recent-booking-head';
  const name=document.createElement('strong');name.textContent=patients.get(String(payload.patientId))||'Patient '+(payload.patientId??'unknown');
  const badge=document.createElement('span');badge.className='badge '+(payload.type==='appointment.cancelled'?'urgent':'');
  badge.textContent=payload.type==='appointment.cancelled'?'Not confirmed � Cancelled':payload.type==='appointment.rescheduled'?'Confirmed � Rescheduled':'Confirmed';
  header.append(name,badge);card.append(header);
  const details=document.createElement('p');
  details.textContent=slot?[slot.doctor_name,slot.department_name,new Date(slot.start_iso).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST'].join(' � '):'Appointment details unavailable after cancellation';
  card.append(details);
  const reference=document.createElement('small');
  reference.textContent='Reference '+payload.appointmentId+' � Updated '+new Date(payload.occurredAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST';
  card.append(reference);target.append(card);
 }
}
async function load(){data=await api('/staff/hospital');$('storage').textContent=data.hospital.name+' / PostgreSQL';$('auth').hidden=true;validationToken='';$('sync').disabled=true;$('metrics').innerHTML=[['Doctors',data.doctors.length],['Doctor slots',data.slots.length],['Sheet allocations',data.slots.filter(s=>s.booking_status==='booked').length],['App reservations',data.slots.filter(s=>s.application_status).length]].map(([name,value])=>`<div class="metric"><span>${name}</span><strong>${value}</strong></div>`).join('');const selected=$('department').value;$('department').innerHTML='<option value="">All departments</option>'+data.departments.map(d=>`<option value="${escape(d.departmentId)}">${escape(d.name)}</option>`).join('');$('department').value=selected;doctors();$('patient-list').innerHTML=table(['Patient ID','Name'],data.patients.map(p=>[p.patientId,p.name]));renderDirectory($('locations'),data.directory,data.departments);reservations();renderBookings();renderRecentBookings();status('Loaded from the Swagat 1.0 database. All displayed hospital/patient data is fictional.');}
function safe(work){return async()=>{try{await work();}catch(error){status(error.message);}};}
$('connect').onclick=safe(async()=>{sessionStorage.setItem('swagat1.supervisor',$('token').value.trim());await load();await refreshHandoffs();$('token').value='';});$('refresh').onclick=safe(async()=>{await load();await refreshHandoffs();});
$('sign-out').onclick=()=>{sessionStorage.removeItem('swagat1.supervisor');location.reload();};
document.querySelectorAll('[data-view]').forEach(button=>button.onclick=()=>{document.querySelectorAll('.view').forEach(view=>view.hidden=view.id!==button.dataset.view);document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b===button));$('title').textContent=button.textContent;if(['reservations','nursing'].includes(button.dataset.view))void safe(load)();});
$('call-filter').onchange=renderHandoffs;
$('date').onchange=roster;$('department').onchange=doctors;$('doctor').onchange=roster;
$('download').onclick=()=>{if(!data)return status('Connect first.');const url=URL.createObjectURL(new Blob([data.csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='swagat-care-allocations.csv';a.click();URL.revokeObjectURL(url);};
$('csv').onchange=safe(async()=>{csv=await $('csv').files[0]?.text()??'';validationToken='';$('sync').disabled=true;$('preview').textContent='File loaded. Validate before syncing.';});
$('validate').onclick=safe(async()=>{validationToken='';$('sync').disabled=true;const result=await api('/staff/schedule/validate',{csv});validationToken=result.validationToken;$('sync').disabled=false;$('preview').textContent=`Validated ${result.rows} slots. ${result.changedSlots} changes, ${result.booked} sheet bookings.`;});
$('sync').onclick=safe(async()=>{if(!validationToken)return;const token=validationToken;validationToken='';$('sync').disabled=true;const result=await api('/staff/schedule/sync',{csv,validationToken:token});await load();$('preview').textContent=`Synced ${result.changedSlots} changes. Patient/voice API availability now reflects these allocations.`;});
if(sessionStorage.getItem('swagat1.supervisor'))void safe(async()=>{await load();await refreshHandoffs();})();
setInterval(()=>{if(data&&(window.swagatAccountUser||sessionStorage.getItem('swagat1.supervisor')))void refreshHandoffs().catch(()=>{$('call-status').textContent='Could not refresh handoffs. Last loaded records are retained.';});},5000);
void mountAccountAuth({role:'supervisor',container:$('auth'),onSession:async()=>{await load();await refreshHandoffs();installAccountManagement();}});
