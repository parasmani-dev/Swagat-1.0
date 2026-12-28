import {api,loadAppointments} from './pin.js';
const department=document.querySelector('#booking-department'),doctor=document.querySelector('#booking-doctor'),slots=document.querySelector('#booking-slots'),find=document.querySelector('#find-slots');
const time=iso=>new Date(iso).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST';
function options(el,rows,id){el.replaceChildren(...rows.map(row=>{const o=document.createElement('option');o.value=row[id];o.textContent=row.name;return o;}));}
function error(e){slots.textContent=e.message;slots.setAttribute('role','alert');}
let selectionVersion=0;
async function doctors(){
 const version=++selectionVersion;
 slots.replaceChildren();
 doctor.replaceChildren();
 const rows=await api('/directory/doctors?departmentId='+encodeURIComponent(department.value));
 if(version===selectionVersion)options(doctor,rows,'doctorId');
}
doctor.onchange=()=>{selectionVersion++;slots.replaceChildren();};
department.onchange=()=>doctors().catch(error);
document.querySelector('#book-consultation').onsubmit=e=>e.preventDefault();
find.onclick=async()=>{if(!document.querySelector('#book-consultation').reportValidity())return;const version=selectionVersion;find.disabled=true;slots.removeAttribute('role');slots.textContent='Loading available times…';try{const rows=await api('/slots?doctorId='+encodeURIComponent(doctor.value));if(version!==selectionVersion)return;slots.replaceChildren();if(!rows.length)slots.textContent='No available appointments for this doctor.';for(const row of rows){const button=document.createElement('button');button.type='button';button.className='slot';button.textContent='Book '+time(row.startsAt);const requestKey=crypto.randomUUID();button.onclick=async()=>{if(!confirm('Confirm consultation with '+doctor.selectedOptions[0].textContent+' at '+time(row.startsAt)+'?'))return;slots.querySelectorAll('button').forEach(b=>b.disabled=true);try{await api('/appointments',{method:'POST',body:{slotId:row.slotId,confirmedByPatient:true},headers:{'idempotency-key':requestKey}});slots.textContent='Appointment confirmed.';await loadAppointments();}catch(e){error(e);}finally{slots.querySelectorAll('button').forEach(b=>b.disabled=false);}};slots.append(button);}}catch(e){error(e);}finally{find.disabled=false;}};
document.querySelector('#sign-out').addEventListener('click',()=>slots.replaceChildren());
api('/directory/departments').then(async rows=>{options(department,rows,'departmentId');await doctors();}).catch(error);
