fetch('/patient-mode').then(response => response.json()).then(mode => { if (mode.patientPin) location.replace('/patient'); }).catch(() => {});
const apiOrigin=window.SWAGAT_API_ORIGIN||'/v1';
const $=id=>document.getElementById(id),status=$('status'),key='swagat1.patient.accessToken';
const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const dateTime=iso=>new Date(iso).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'});
const day=iso=>new Date(iso).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
let doctors=[];
async function api(path,{body,method=body?'POST':'GET',requestKey}={}){
 const token=sessionStorage.getItem(key);const response=await fetch(apiOrigin+path,{method,headers:{...(token?{authorization:'Bearer '+token}:{}),...(body?{'content-type':'application/json'}:{}),...(requestKey?{'idempotency-key':requestKey}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok)throw new Error(result.message||'Request failed.');return result;
}
function message(text,error=false){status.textContent=text;status.className=error?'notice error':'notice success';}
function safe(fn){return async event=>{try{await fn(event);}catch(error){message(error.message,true);}};}
function option(value,label){return `<option value="${escape(value)}">${escape(label)}</option>`;}
async function loadDoctors(){doctors=await api('/directory/doctors?departmentId='+encodeURIComponent($('department').value));$('doctor').innerHTML=doctors.map(d=>option(d.doctorId,d.name)).join('');$('slots').textContent='';}
async function directory(){const departments=await api('/directory/departments');$('directory').innerHTML='<ul>'+departments.map(d=>'<li>'+escape(d.name)+'</li>').join('')+'</ul>';$('department').innerHTML=departments.map(d=>option(d.departmentId,d.name)).join('');await loadDoctors();}
$('load-directory').onclick=safe(directory);$('department').onchange=safe(loadDoctors);
$('start-verification').onclick=safe(async()=>{
 const patientId=$('patient-id').value.trim();if(!/^\d+$/.test(patientId))throw new Error('Enter a numeric patient ID.');
 const challenge=await api('/verification/challenges',{body:{patientId}});$('verification').innerHTML='<label>Verification code<input id="verification-code" type="password" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}"></label><button id="confirm-verification">Verify patient</button>';
 $('confirm-verification').onclick=safe(async()=>{const session=await api('/verification/confirm',{body:{challengeId:challenge.challengeId,code:$('verification-code').value.trim()}});sessionStorage.setItem(key,session.accessToken);document.querySelectorAll('.private').forEach(el=>el.classList.add('visible'));message('Patient '+session.patientId+' verified.');await appointments();});
 message('Enter the verification code. The fictional local provider uses 123456.');
});
$('logout').onclick=()=>{sessionStorage.removeItem(key);location.reload();};
$('registration').onsubmit=safe(async event=>{event.preventDefault();const body=Object.fromEntries(new FormData(event.target));const registered=await api('/patients',{body});$('patient-id').value=registered.patientId;message('Registered '+registered.name+' with patient ID '+registered.patientId+'. Verify this ID to continue. No scan order was created.');});
$('load-slots').onclick=safe(async()=>{
 if(!sessionStorage.getItem(key))throw new Error('Verify your patient ID first.');
 const slots=(await api('/slots?doctorId='+encodeURIComponent($('doctor').value))).filter(s=>day(s.startsAt)===$('visit-date').value);
 $('slots').replaceChildren();if(!slots.length){$('slots').textContent='This doctor has no available slots on this date. Choose another doctor or date.';return;}
 for(const slot of slots){const button=document.createElement('button');button.className='slot';button.textContent=dateTime(slot.startsAt)+' IST';button.onclick=safe(async()=>{if(!confirm('Confirm appointment with '+(doctors.find(d=>d.doctorId===slot.doctorId)?.name??slot.doctorId)+' at '+dateTime(slot.startsAt)+' IST?'))return;const result=await api('/appointments',{body:{slotId:slot.slotId,confirmedByPatient:true},requestKey:crypto.randomUUID()});$('appointment').textContent=result.status+' / '+result.appointmentId;button.disabled=true;message('Appointment saved.');await appointments();});$('slots').append(button);}
});
async function appointments(){const rows=await api('/appointments');$('appointments').innerHTML=rows.map(a=>`<p><strong>${escape(a.kind)} / ${escape(a.status)}</strong><br>${escape(dateTime(a.slot.startsAt))} IST<br>Reference: ${escape(a.appointmentId)}</p>`).join('')||'No appointments yet.';}
$('load-appointments').onclick=safe(appointments);
$('load-orders').onclick=safe(async()=>{
 const orders=await api('/diagnostic-orders');$('orders').replaceChildren();if(!orders.length){$('orders').textContent='No existing clinician scan orders are attached to this patient.';return;}
 for(const order of orders){const panel=document.createElement('section');panel.className='notice';const heading=document.createElement('h3');heading.textContent=order.orderId;panel.append(heading);
  if(order.scan){const text=document.createElement('p');text.textContent=`Scan ${order.scan.status}: ${order.scan.appointmentId}. Review ${order.review.status}: ${order.review.appointmentId}. Report: ${order.report.status}. Use the approved review-change workflow for an existing booking.`;panel.append(text);$('orders').append(panel);continue;}
  const slots=(await api('/diagnostic-orders/'+encodeURIComponent(order.orderId)+'/slots')).filter(s=>day(s.startsAt)===$('visit-date').value);
  const scans=slots.filter(s=>s.serviceId==='scan'),reviews=slots.filter(s=>s.serviceId==='review');
  const scan=document.createElement('select'),review=document.createElement('select'),explanation=document.createElement('p'),book=document.createElement('button');
  scan.innerHTML=scans.map(s=>option(s.slotId,'Scan '+dateTime(s.startsAt))).join('');
  function update(){const selected=scans.find(s=>s.slotId===scan.value);if(!selected){review.replaceChildren();book.disabled=true;explanation.textContent='No available scan slots on this date.';return;}const ready=new Date(Date.parse(selected.endsAt)+120*60000);const earliest=ready.getTime()+30*60000;const selectedDoctor=$('doctor').value;const eligible=reviews.filter(s=>!selectedDoctor||s.doctorId===selectedDoctor);review.innerHTML=eligible.map(s=>`<option value="${escape(s.slotId)}" ${Date.parse(s.startsAt)<earliest?'disabled':''}>${escape(dateTime(s.startsAt))}${Date.parse(s.startsAt)<earliest?' — rejected: report + buffer':''}</option>`).join('');const first=eligible.find(s=>Date.parse(s.startsAt)>=earliest);review.value=first?.slotId??'';book.disabled=!first;explanation.textContent='Report estimated '+dateTime(ready)+' IST. Review must start after '+dateTime(new Date(earliest))+' IST. Availability is checked again when booking.';}
  scan.onchange=update;book.textContent='Confirm scan and linked review';book.onclick=safe(async()=>{const selected=scans.find(s=>s.slotId===scan.value);if(!selected||!review.value)throw new Error('Choose an available scan and eligible review.');if(!confirm('Confirm scan '+dateTime(selected.startsAt)+' and review '+dateTime(reviews.find(s=>s.slotId===review.value).startsAt)+' IST?'))return;await api('/diagnostic-orders/'+encodeURIComponent(order.orderId)+'/book',{body:{scanSlotId:scan.value,reviewSlotId:review.value,expectedReadyAt:new Date(Date.parse(selected.endsAt)+120*60000).toISOString(),confirmedByPatient:true},requestKey:crypto.randomUUID()});book.disabled=true;message('Both scan and review were saved.');await appointments();});panel.append(scan,review,explanation,book);update();$('orders').append(panel);
 }
});
void safe(directory)();if(sessionStorage.getItem(key)){document.querySelectorAll('.private').forEach(el=>el.classList.add('visible'));void safe(appointments)();}
