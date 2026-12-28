import {api,loadAppointments} from './pin.js';

const form=document.querySelector('#book-consultation');
const department=document.querySelector('#booking-department');
const doctor=document.querySelector('#booking-doctor');
const slots=document.querySelector('#booking-slots');
const find=document.querySelector('#find-slots');
const review=document.querySelector('#booking-review');
const confirmBooking=document.querySelector('#confirm-booking');
let selectionVersion=0;
let selectedSlot=null;
let bookingKey=null;

const format=iso=>new Date(iso).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST';
function options(select,rows,key){
 select.replaceChildren(...rows.map(row=>{const option=document.createElement('option');option.value=row[key];option.textContent=row.name;return option;}));
}
function clearSelection(){
 selectionVersion++;
 selectedSlot=null;
 bookingKey=null;
 review.hidden=true;
 slots.replaceChildren();
}
function showError(error){slots.textContent=error.message;slots.setAttribute('role','alert');review.hidden=true;}
async function loadDoctors(){
 clearSelection();
 const version=selectionVersion;
 doctor.replaceChildren();
 try{
  const rows=await api('/directory/doctors?departmentId='+encodeURIComponent(department.value));
  if(version===selectionVersion)options(doctor,rows,'doctorId');
 }catch(error){if(version===selectionVersion)showError(error);}
}
function showReview(row){
 selectedSlot=row;
 bookingKey=crypto.randomUUID();
 review.querySelector('dl').replaceChildren();
 for(const [label,value] of [['Department',department.selectedOptions[0]?.textContent],['Doctor',doctor.selectedOptions[0]?.textContent],['Date and time',format(row.startsAt)],['Patient',window.swagatAccountUser?.name||'Your patient account']]){
  const item=document.createElement('div');
  const term=document.createElement('dt');term.textContent=label;
  const detail=document.createElement('dd');detail.textContent=value;
  item.append(term,detail);review.querySelector('dl').append(item);
 }
 review.hidden=false;
 review.scrollIntoView({block:'nearest',behavior:'smooth'});
}
form.onsubmit=event=>event.preventDefault();
department.onchange=loadDoctors;
doctor.onchange=clearSelection;
find.onclick=async()=>{
 if(!form.reportValidity())return;
 const version=selectionVersion;
 find.disabled=true;
 review.hidden=true;
 slots.removeAttribute('role');
 slots.textContent='Loading available times…';
 try{
  const rows=await api('/slots?doctorId='+encodeURIComponent(doctor.value));
  if(version!==selectionVersion)return;
  slots.replaceChildren();
  if(!rows.length){slots.textContent='No available appointments for this doctor.';return;}
  const groups=Object.groupBy(rows,row=>new Date(row.startsAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'full'}));
  const title=document.createElement('h3');title.textContent='Choose a date';title.className='booking-step-title';slots.append(title);
  const hint=document.createElement('p');hint.className='booking-date-hint';hint.textContent='Scroll to see more dates →';slots.append(hint);
  const dates=document.createElement('div');dates.className='booking-dates';slots.append(dates);
  const day=document.createElement('section');day.className='booking-day';day.hidden=true;slots.append(day);
  for(const [date,daySlots] of Object.entries(groups)){
   const dateButton=document.createElement('button');dateButton.type='button';dateButton.className='booking-date';
   dateButton.textContent=date+' · '+daySlots.length+' times';dateButton.setAttribute('aria-pressed','false');
   dateButton.onclick=()=>{
    dates.querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button===dateButton)));
    review.hidden=true;selectedSlot=null;bookingKey=null;
    day.replaceChildren();day.hidden=false;
    const heading=document.createElement('h3');heading.textContent='Available times · '+date;day.append(heading);
    const choices=document.createElement('div');choices.className='booking-times';
    for(const row of daySlots){
    const button=document.createElement('button');button.type='button';button.className='slot';
    button.textContent=new Date(row.startsAt).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'numeric',minute:'2-digit'});
    button.onclick=()=>{slots.querySelectorAll('.slot').forEach(choice=>choice.setAttribute('aria-pressed',String(choice===button)));showReview(row);};
    choices.append(button);
    }
    day.append(choices);
   };
   dates.append(dateButton);
  }
 }catch(error){if(version===selectionVersion)showError(error);}finally{find.disabled=false;}
};
document.querySelector('#change-booking').onclick=()=>{review.hidden=true;selectedSlot=null;bookingKey=null;slots.querySelectorAll('.slot').forEach(choice=>choice.setAttribute('aria-pressed','false'));};
confirmBooking.onclick=async()=>{
 if(!selectedSlot)return;
 confirmBooking.disabled=true;
 const row=selectedSlot;
 try{
  await api('/appointments',{method:'POST',body:{slotId:row.slotId,confirmedByPatient:true},headers:{'idempotency-key':bookingKey}});
  review.hidden=true;selectedSlot=null;bookingKey=null;
  slots.textContent='Appointment confirmed. You can view it below.';
  await loadAppointments();
 }catch(error){showError(error);}finally{confirmBooking.disabled=false;}
};
document.querySelector('#sign-out').addEventListener('click',clearSelection);
api('/directory/departments').then(async rows=>{options(department,rows,'departmentId');await loadDoctors();}).catch(showError);
