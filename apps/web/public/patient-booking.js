import {api,loadAppointments} from './pin.js';
import {watchScheduleAvailability} from './schedule-availability-watch.js';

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
let hasResults=false;
let readingSlots=false;

const format=iso=>new Date(iso).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST';
function progress(index){document.querySelectorAll('.booking-progress li').forEach((step,i)=>{step.classList.toggle('is-complete',i<index);if(i===index)step.setAttribute('aria-current','step');else step.removeAttribute('aria-current');});}
function options(select,rows,key,placeholderText){
 const placeholder=new Option(placeholderText,'');
 placeholder.disabled=true;
 placeholder.selected=true;
 select.replaceChildren(placeholder,...rows.map(row=>{const option=document.createElement('option');option.value=row[key];option.textContent=row.name;return option;}));
}
function syncFindButton(){find.disabled=!department.value||!doctor.value;}
function clearSelection(){
 selectionVersion++;
 selectedSlot=null;
 bookingKey=null;
 hasResults=false;
 review.hidden=true;
 slots.replaceChildren();
 progress(0);
 syncFindButton();
}
function showError(error){slots.textContent=error.message;slots.setAttribute('role','alert');review.hidden=true;}
async function loadDoctors(){
 clearSelection();
 const version=selectionVersion;
 if(!department.value){
  options(doctor,[],'doctorId','Select doctor');
  doctor.disabled=true;
  syncFindButton();
  return;
 }
 doctor.disabled=true;
 options(doctor,[],'doctorId','Loading doctors…');
 try{
  const rows=await api('/directory/doctors?departmentId='+encodeURIComponent(department.value));
  if(version===selectionVersion){
   options(doctor,rows,'doctorId','Select doctor');
   doctor.disabled=!rows.length;
   syncFindButton();
  }
 }catch(error){if(version===selectionVersion){doctor.disabled=true;showError(error);}}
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
 progress(2);
 review.scrollIntoView({block:'nearest',behavior:'smooth'});
}
form.onsubmit=event=>event.preventDefault();
department.onchange=loadDoctors;
doctor.onchange=clearSelection;
async function loadSlots(keepDate=false){
 if(readingSlots||!form.reportValidity())return false;
 readingSlots=true;
 const chosenDate=keepDate?slots.querySelector('.booking-date[aria-pressed="true"]')?.dataset.date:null;
 const version=selectionVersion;
 find.disabled=true;
 review.hidden=true;
 selectedSlot=null;
 bookingKey=null;
 slots.removeAttribute('role');
 slots.textContent='Loading available times…';
 try{
  const rows=await api('/slots?doctorId='+encodeURIComponent(doctor.value));
  if(version!==selectionVersion)return;
  hasResults=true;
  slots.replaceChildren();
  if(!rows.length){const empty=document.createElement('div');empty.className='booking-empty';empty.textContent='No available appointments for this doctor. Try another doctor or check again later.';slots.append(empty);progress(0);return;}
  progress(1);
  const groups=Object.groupBy(rows,row=>new Date(row.startsAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'full'}));
  const calendar=document.createElement('details');calendar.className='booking-calendar';calendar.open=true;
  const title=document.createElement('summary');title.textContent='02 / Choose a date';calendar.append(title);
  const hint=document.createElement('p');hint.className='booking-date-hint';hint.textContent='All appointment times are in India Standard Time. Scroll for more dates →';calendar.append(hint);
  const dates=document.createElement('div');dates.className='booking-dates';calendar.append(dates);slots.append(calendar);
  const day=document.createElement('section');day.className='booking-day';day.hidden=true;slots.append(day);
  for(const [date,daySlots] of Object.entries(groups)){
   const dateButton=document.createElement('button');dateButton.type='button';dateButton.className='booking-date';
   dateButton.dataset.date=date;
   dateButton.setAttribute('aria-label',date+' · '+daySlots.length+' available times');dateButton.setAttribute('aria-pressed','false');
   for(const [className,text] of [['date-weekday',new Date(daySlots[0].startsAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',weekday:'short'})],['date-number',new Date(daySlots[0].startsAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric'})],['date-month',new Date(daySlots[0].startsAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',month:'short',year:'numeric'})],['date-count',daySlots.length+' times']]){const part=document.createElement('span');part.className=className;part.textContent=text;dateButton.append(part);}
   dateButton.onclick=()=>{
    dates.querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button===dateButton)));
    review.hidden=true;selectedSlot=null;bookingKey=null;
    progress(1);
    day.replaceChildren();day.hidden=false;
    const heading=document.createElement('h3');heading.textContent='Available times · '+date;day.append(heading);
    const periods=new Map();
    for(const row of daySlots){
    const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',hourCycle:'h23'}).format(new Date(row.startsAt)));
    const period=hour<12?'Morning':hour<17?'Afternoon':'Evening';
    if(!periods.has(period)){
     const group=document.createElement('details');group.className='booking-time-group';group.open=periods.size===0;
     const summary=document.createElement('summary');summary.textContent=period;const choices=document.createElement('div');choices.className='booking-times';group.append(summary,choices);day.append(group);periods.set(period,{group,choices,count:0});
    }
    const current=periods.get(period);current.count++;
    const button=document.createElement('button');button.type='button';button.className='slot';
    button.textContent=new Date(row.startsAt).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'numeric',minute:'2-digit'});
    button.onclick=()=>{slots.querySelectorAll('.slot').forEach(choice=>choice.setAttribute('aria-pressed',String(choice===button)));showReview(row);};
    current.choices.append(button);
    }
    for(const [period,{group,count}] of periods)group.querySelector('summary').textContent=period+' · '+count+' available times';
   };
   dates.append(dateButton);
   if(chosenDate===date)dateButton.click();
  }
 }catch(error){if(version===selectionVersion)showError(error);return false;}
 finally{readingSlots=false;syncFindButton();}
}
find.onclick=()=>loadSlots();
void watchScheduleAvailability({onChange:()=>{
 if(!hasResults)return true;
 if(readingSlots||confirmBooking.disabled)return false;
 return loadSlots(true);
}});
document.querySelector('#change-booking').onclick=()=>{review.hidden=true;selectedSlot=null;bookingKey=null;progress(1);slots.querySelectorAll('.slot').forEach(choice=>choice.setAttribute('aria-pressed','false'));};
confirmBooking.onclick=async()=>{
 if(!selectedSlot)return;
 confirmBooking.disabled=true;
 const row=selectedSlot;
 try{
  await api('/appointments',{method:'POST',body:{slotId:row.slotId,confirmedByPatient:true},headers:{'idempotency-key':bookingKey}});
  review.hidden=true;selectedSlot=null;bookingKey=null;
  hasResults=false;
  slots.textContent='Appointment confirmed. You can view it below.';
  progress(3);
  await loadAppointments();
 }catch(error){showError(error);}finally{confirmBooking.disabled=false;}
};
document.querySelector('#sign-out').addEventListener('click',clearSelection);
api('/directory/departments').then(rows=>{options(department,rows,'departmentId','Select department');options(doctor,[],'doctorId','Select doctor');doctor.disabled=true;syncFindButton();}).catch(showError);
