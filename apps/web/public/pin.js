import {mountPatientNotifications} from './patient-notifications.js';
const apiOrigin = window.SWAGAT_API_ORIGIN || '/patient-api';
const status = document.querySelector('#status');
let session;
let challengeId;
let pinMode = false;
let diagnostics = false;
let referenceTime=null;
const appointmentNow=()=>referenceTime??Date.now();
const auth = document.querySelector('#auth-card');
const form = document.querySelector('#sign-in');
const patientId = document.querySelector('#patient-id');
const code = document.querySelector('#verification-code');
const submit = document.querySelector('#submit');
const signOut = document.querySelector('#sign-out');
export {api,loadAppointments};
async function api(path, options = {}) {
  const response = await fetch(apiOrigin + path, {
    ...options,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(session?.accessToken ? { authorization: 'Bearer ' + session.accessToken } : {}),
      ...(window.swagatCsrf?{'x-csrf-token':window.swagatCsrf}:{}),
      ...options.headers,
    },
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message || 'Request failed'),{status:response.status,code:data.code});
  return data;
}
function showError(error) { status.hidden = false; status.textContent = error.message; status.className = 'notice error'; }

const dashboard = document.querySelector('#appointments');
const list = document.querySelector('#appointment-list');
const history = document.querySelector('#history');
const historyList = document.querySelector('#history-list');
const refresh = document.querySelector('#refresh-appointments');
const indiaTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'long', timeStyle: 'short',
});

function consultationRescheduler(appointment,doctor,current){
 const open=document.createElement('button');open.type='button';open.className='secondary';open.textContent='Reschedule appointment';
 const panel=document.createElement('form');panel.className='reschedule-panel';panel.hidden=true;
 const heading=document.createElement('h3');heading.textContent='Choose a new appointment time';
 const description=document.createElement('p');description.textContent='Available times with '+(doctor?.name??'your current doctor')+'. Your existing appointment stays booked until the new time is confirmed.';
 const progress=document.createElement('p');progress.className='reschedule-status';progress.setAttribute('role','status');
 const error=document.createElement('p');error.className='account-message';error.setAttribute('role','alert');
 const label=document.createElement('label');label.textContent='New appointment time';
 const choice=document.createElement('select');choice.id='reschedule-slot-'+appointment.appointmentId;choice.required=true;label.htmlFor=choice.id;
 const actions=document.createElement('div');actions.className='appointment-actions';
 const confirm=document.createElement('button');confirm.type='submit';confirm.textContent='Confirm new time';confirm.disabled=true;
 const reload=document.createElement('button');reload.type='button';reload.className='secondary';reload.textContent='Refresh available times';
 const close=document.createElement('button');close.type='button';close.className='secondary';close.textContent='Keep current appointment';
 actions.append(confirm,reload,close);panel.append(heading,description,progress,label,choice,error,actions);
 let rows=[],busy=false,requestKey=null,keySlot=null,revision=0;
 const active=()=>current===session&&panel.isConnected&&!panel.hidden;
 async function available(){
  if(busy)return;const version=++revision;error.textContent='';progress.textContent='Checking available times…';confirm.disabled=true;reload.disabled=true;choice.disabled=true;
  try{const slots=await api('/slots?doctorId='+encodeURIComponent(appointment.slot.doctorId));if(!active()||version!==revision)return;rows=slots.filter(slot=>slot.slotId!==appointment.slotId&&slot.doctorId===appointment.slot.doctorId&&Date.parse(slot.startsAt)>appointmentNow());
   const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Select a new time';choice.replaceChildren(placeholder,...rows.map(slot=>{const option=document.createElement('option');option.value=slot.slotId;option.textContent=indiaTime.format(new Date(slot.startsAt))+' India time';return option;}));
   progress.textContent=rows.length?'Select a time, then review and confirm the change.':'No alternative times are available for this doctor. Your current appointment is unchanged.';choice.disabled=!rows.length;
  }catch(reason){if(active()&&version===revision){progress.textContent='Your current appointment is unchanged.';error.textContent=reason.message;}}finally{if(version===revision)reload.disabled=false;}
 }
 open.onclick=()=>{panel.hidden=!panel.hidden;open.setAttribute('aria-expanded',String(!panel.hidden));if(!panel.hidden)void available();};open.setAttribute('aria-expanded','false');open.setAttribute('aria-controls','reschedule-'+appointment.appointmentId);panel.id='reschedule-'+appointment.appointmentId;
 choice.onchange=()=>{confirm.disabled=!choice.value;error.textContent='';};reload.onclick=()=>void available();close.onclick=()=>{if(busy)return;revision++;panel.hidden=true;open.setAttribute('aria-expanded','false');open.focus();};
 panel.onsubmit=async event=>{event.preventDefault();if(!active()||busy)return;const target=rows.find(slot=>slot.slotId===choice.value);if(!target)return;
  if(!window.confirm('Move your appointment with '+(doctor?.name??'your doctor')+' from '+indiaTime.format(new Date(appointment.slot.startsAt))+' to '+indiaTime.format(new Date(target.startsAt))+' India time?'))return;
  if(keySlot!==target.slotId){requestKey=crypto.randomUUID();keySlot=target.slotId;}busy=true;confirm.disabled=true;reload.disabled=true;close.disabled=true;choice.disabled=true;open.disabled=true;error.textContent='';progress.textContent='Confirming the new appointment time…';
  try{await api('/appointments/'+encodeURIComponent(appointment.appointmentId)+'/reschedule',{method:'POST',headers:{'idempotency-key':requestKey},body:{slotId:target.slotId,confirmedByPatient:true}});if(current===session){await loadAppointments();status.textContent='Appointment rescheduled. Your original appointment reference is unchanged.';}}
  catch(reason){if(active()){progress.textContent=reason.status===409?'Availability changed. Refresh available times before trying again.':'The change could not be confirmed. Retry the same time to check the result safely.';error.textContent=reason.message;if(reason.status!==409)confirm.disabled=false;}}
  finally{busy=false;reload.disabled=false;close.disabled=false;choice.disabled=false;open.disabled=false;}
 };
 return {button:open,panel};
}

async function visitCard(order, appointments, current, doctors) {
  const card = document.createElement('article');
  card.className = 'card';
  const heading = document.createElement('h2');
  heading.textContent = 'Scan and doctor review';
  card.append(heading);
  const date = value => indiaTime.format(new Date(value)) + ' India time';
  const line = text => {
    const row = document.createElement('p');
    row.textContent = text;
    card.append(row);
  };
  const linked = appointments.filter(row => row.diagnosticOrderId === order.orderId)
    .sort((a, b) => Date.parse(a.slot.startsAt) - Date.parse(b.slot.startsAt));
  line('Diagnostic Centre · Ground Floor');
  for (const row of linked) {
    const doctor = doctors.find(item => item.doctorId === row.slot.doctorId);
    line((row.kind === 'SCAN' ? 'Scan' : doctor?.name ?? 'Doctor review') + ' · ' + date(row.slot.startsAt) + ' · ' + row.status);
  }
  const ready = order.report.actualReadyAt || order.report.expectedReadyAt;
  if (ready) line((order.report.actualReadyAt ? 'Report ready' : 'Report expected') + ' · ' + date(ready));
  if (order.requiresStaffFollowUp) {
    line('Please contact reception about this visit.');
  } else if (!order.scan || order.reviewNeedsReschedule) {
    const path = '/diagnostic-orders/' + encodeURIComponent(order.orderId);
    const existing = appointments.filter(row => row.kind === 'CONSULTATION' && row.status === 'CONFIRMED'
      && Date.parse(row.slot.startsAt) > appointmentNow());
    const options = !order.scan && existing.length
      ? (await Promise.all(existing.map(async row => {
        const choices = await api(path + '/visit-options?appointmentId=' + encodeURIComponent(row.appointmentId));
        return choices.slice(0, 1);
      }))).flat()
      : await api(path + '/visit-options');
    if (!options.length) line('No suitable times available. Please contact reception.');
    for (const option of options) {
      const change = Boolean(order.scan);
      const doctor = doctors.find(item => item.doctorId === option.review.doctorId);
      const label = option.existingAppointmentId
        ? 'Book scan ' + date(option.scan.startsAt) + ' and keep ' + doctor.name + ' on ' + date(option.review.startsAt)
        : change ? 'Move review only to ' + date(option.review.startsAt)
        : 'Book scan ' + date(option.scan.startsAt) + ' and review ' + date(option.review.startsAt);
      const button = document.createElement('button');
      button.textContent = label;
      button.addEventListener('click', async () => {
        if (session !== current || !window.confirm(label + '?')) return;
        button.disabled = true;
        try {
          await api(path + (change ? '/review/reschedule' : '/book'), {
            method: 'POST', headers: { 'idempotency-key': crypto.randomUUID() },
            body: change ? { slotId: option.review.slotId, approvalId: option.approvalId, confirmedByPatient: true }
              : { scanSlotId: option.scan.slotId, reviewSlotId: option.review.slotId,
                  expectedReadyAt: option.expectedReadyAt, existingAppointmentId: option.existingAppointmentId, confirmedByPatient: true },
          });
          if (session === current) await loadAppointments();
        } catch (error) {
          if (session === current) showError(error);
          button.disabled = false;
        }
      });
      card.append(button);
    }
  }
  return card;
}

async function loadAppointments() {
  const current = session;
  dashboard.hidden = false;
  refresh.disabled = true;
  history.hidden = true;
  history.open = false;
  historyList.replaceChildren();
  list.textContent = 'Loading appointments…';
  try {
    const [appointments, doctors, departments, orders] = await Promise.all([
      api('/appointments'), api('/directory/doctors'), api('/directory/departments'),
      diagnostics ? api('/diagnostic-orders') : [],
    ]);
    if (current !== session) return;
    const visits = await Promise.all(orders.map(order => visitCard(order, appointments, current, doctors)));
    if (current !== session) return;
    list.replaceChildren();
    visits.forEach((card, index) => {
      const order = orders[index];
      const past = order.review && (order.review.status === 'CANCELLED' ||
        appointments.some(row => row.appointmentId === order.review.appointmentId && Date.parse(row.slot.startsAt) <= appointmentNow()));
      (past ? historyList : list).append(card);
    });
    appointments.sort((a, b) => Date.parse(a.slot.startsAt) - Date.parse(b.slot.startsAt));
    for (const appointment of appointments) {
      if (appointment.patientId !== session.patientId || appointment.diagnosticOrderId) continue;
      const doctor = doctors.find(item => item.doctorId === appointment.slot.doctorId);
      const department = departments.find(item => item.departmentId === doctor?.departmentId);
      const card = document.createElement('article');
      card.className = 'card';
      card.dataset.appointmentId=appointment.appointmentId;
      const title = document.createElement('h2');
      title.textContent = doctor?.name ?? appointment.kind;
      const time = document.createElement('time');
      time.dateTime = appointment.slot.startsAt;
      time.textContent = indiaTime.format(new Date(time.dateTime)) + ' India time';
      const details = document.createElement('p');
      details.textContent = [department?.name, department?.location].filter(Boolean).join(' · ');
      const state = document.createElement('strong');
      state.textContent = appointment.status;
      card.append(title, time, details, state);
      const upcoming = appointment.status !== 'CANCELLED' && Date.parse(time.dateTime) > appointmentNow();
      if (appointment.status === 'CONFIRMED' && upcoming) {
        const reschedule=consultationRescheduler(appointment,doctor,current);
        const cancel = document.createElement('button');
        cancel.textContent = 'Cancel appointment';
        cancel.addEventListener('click', async () => {
          if (current !== session) return;
          if (!window.confirm(`Cancel the appointment with ${title.textContent} on ${time.textContent}?`)) return;
          cancel.disabled = true;
          try {
            await api('/appointments/' + encodeURIComponent(appointment.appointmentId) + '/cancel', {
              method: 'POST',
              headers: {
                'idempotency-key': crypto.randomUUID(),
              },
              body: { confirmedByPatient: true, expectedSlotId: appointment.slotId },
            });
            if (current === session) await loadAppointments();
          } catch (error) {
            if (current === session) showError(error);
            cancel.disabled = false;
          }
        });
        const actions = document.createElement('div');
        actions.className = 'appointment-actions';
        actions.append(reschedule.button,cancel);
        card.append(actions,reschedule.panel);
      }
      (upcoming ? list : historyList).append(card);
    }
    if (!list.childElementCount) list.textContent = 'No upcoming appointments.';
    history.hidden = !historyList.childElementCount;
    status.textContent = 'Patient ID ' + session.patientId;
    status.className = 'notice success';
  } catch (error) {
    if (current !== session) return;
    list.replaceChildren();

    showError(error);
  } finally {
    refresh.disabled = false;
  }
}

refresh.addEventListener('click', loadAppointments);
submit.disabled = true;
fetch('/patient-mode').then(response => response.json()).then(async mode => {
  if (mode.message) throw new Error(mode.message);
  if(mode.authMode==='accounts'){
    referenceTime=mode.referenceTime?Date.parse(mode.referenceTime):null;
    diagnostics=true;
    const {mountAccountAuth}=await import('./account-auth.js');
    await mountAccountAuth({role:'patient',container:auth,onSession:async user=>{session={patientId:user.patientId};auth.hidden=true;signOut.hidden=false;await Promise.all([loadAppointments(),mountPatientNotifications(api),import("./portal-records.js").then(module=>module.loadPatientRecord())]);}});
    return;
  }
  pinMode = mode.patientPin;
  diagnostics = mode.diagnostics;
  if (pinMode) {
    code.parentElement.hidden = false;
    code.parentElement.firstChild.textContent = 'Patient PIN';
    code.type = 'password';
    code.required = true;
    submit.textContent = 'Sign in';
  }
  submit.disabled = false;
}).catch(showError).finally(()=>document.documentElement.classList.remove('session-pending'));
form.addEventListener('submit', async event => {
  event.preventDefault();
  submit.disabled = true;
  try {
    if (!pinMode && !challengeId) {
      const challenge = await api('/verification/challenges', {
        method: 'POST', body: { patientId: patientId.value },
      });
      challengeId = challenge.challengeId;
      patientId.readOnly = true;
      code.parentElement.hidden = false;
      code.required = true;
      code.focus();
      submit.textContent = 'Verify patient';
      status.textContent = 'Enter your verification code.';
      return;
    }
    session = await api(pinMode ? '/verification/pin' : '/verification/confirm', {
      method: 'POST', body: pinMode ? { patientId: patientId.value, pin: code.value } : { challengeId, code: code.value },
    });
    code.value = '';
    auth.hidden = true;
    signOut.hidden = false;
    await loadAppointments();
  } catch (error) {
    showError(error);
  } finally {
    submit.disabled = false;
  }
});

signOut.addEventListener('click', () => {
  if(window.swagatAccountMode)return;
  session = undefined;
  historyList.replaceChildren();
  history.hidden = true;
  challengeId = undefined;
  list.replaceChildren();
  dashboard.hidden = true;
  signOut.hidden = true;
  auth.hidden = false;
  form.reset();
  patientId.readOnly = false;
  code.required = pinMode;
  code.parentElement.hidden = !pinMode;
  submit.textContent = pinMode ? 'Sign in' : 'Send verification';
  status.className = 'notice';
  status.textContent = 'Sign in with your patient ID.';
  location.replace('/workspaces.html#workspaces');
});
