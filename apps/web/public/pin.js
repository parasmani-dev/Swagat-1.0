import {mountPatientNotifications} from './patient-notifications.js?v=status-fix';
import { watchScheduleAvailability } from './schedule-availability-watch.js';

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

const indiaDayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const indiaDayLabel = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
const indiaShortTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });

function appointmentStatusBadge(label, tone = 'pending') {
  const badge = document.createElement('span');
  badge.className = `badge appointment-status is-${tone}`;
  badge.textContent = label;
  return badge;
}

function appointmentHeader(typeLabel, titleText, statusLabel, tone) {
  const head = document.createElement('div');
  head.className = 'appointment-head';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'appointment-title';
  const type = document.createElement('small');
  type.className = 'appointment-type';
  type.textContent = typeLabel;
  const heading = document.createElement('h2');
  heading.textContent = titleText;
  titleWrap.append(type, heading);
  head.append(titleWrap, appointmentStatusBadge(statusLabel, tone));
  return head;
}

function appointmentMetaRow(label, value, isTime = false) {
  const row = document.createElement('div');
  row.className = 'appointment-meta-row';
  const key = document.createElement('dt');
  key.textContent = label;
  const val = document.createElement('dd');
  if (isTime) {
    const time = document.createElement('time');
    time.dateTime = value;
    time.textContent = indiaTime.format(new Date(value)) + ' India time';
    val.append(time);
  } else {
    val.textContent = value;
  }
  row.append(key, val);
  return row;
}

const openDiagnosticPickers=new Map();
void watchScheduleAvailability({onChange:async()=>{
  for(const [container,entry] of openDiagnosticPickers){
    if(!container.isConnected||entry.current!==session)openDiagnosticPickers.delete(container);
  }
  if([...openDiagnosticPickers.values()].some(entry=>entry.busy))return false;
  await Promise.all([...openDiagnosticPickers.values()].map(entry=>entry.refresh()));
}});

function renderDiagnosticPicker(container, options) {
  const {order, appointments, current, doctors, departments=[], path, change}=options;
  const entry={current,busy:true,refresh:()=>renderDiagnosticPicker(container,options)};
  openDiagnosticPickers.set(container,entry);
  container.replaceChildren();
  const loading = document.createElement('p');
  loading.className = 'diagnostic-hint';
  loading.textContent = 'Loading available times…';
  container.append(loading);
  const date = value => indiaTime.format(new Date(value)) + ' India time';

  return (async () => {
    try {
      const existing = appointments.filter(row => row.kind === 'CONSULTATION' && row.status === 'CONFIRMED'
        && Date.parse(row.slot.startsAt) > appointmentNow());
      const raw = !order.scan && existing.length
        ? (await Promise.all(existing.map(async row => {
          const choices = await api(path + '/visit-options?appointmentId=' + encodeURIComponent(row.appointmentId));
          return choices.slice(0, 1);
        }))).flat()
        : await api(path + '/visit-options');
      if (session !== current) return;
      const seen = new Set();
      const allOptions = raw.filter(option => {
        const key = `${option.existingAppointmentId ?? ''}|${option.review?.departmentId ?? ''}|${option.review?.doctorId ?? ''}|${option.scan?.startsAt ?? ''}|${option.review?.startsAt ?? ''}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      container.replaceChildren();
      if (!allOptions.length) {
        const empty = document.createElement('p');
        empty.className = 'diagnostic-hint';
        empty.textContent = 'No suitable times available. Please contact reception.';
        container.append(empty);
        return;
      }

      const deptName = id => departments.find(d => d.departmentId === id)?.name ?? id ?? 'Department';
      const availableDeptIds = [...new Set(allOptions.map(o => o.review?.departmentId).filter(Boolean))]
        .sort((a, b) => deptName(a).localeCompare(deptName(b)));

      const filterBar = document.createElement('div');
      filterBar.className = 'diagnostic-filters';

      const deptLabel = document.createElement('label');
      deptLabel.textContent = 'Review department';
      const deptSelect = document.createElement('select');
      deptSelect.setAttribute('aria-label', 'Review department');
      const deptPlaceholder = new Option('Select department', '');
      deptPlaceholder.disabled = true;
      deptPlaceholder.selected = true;
      deptSelect.append(deptPlaceholder);
      for (const id of availableDeptIds) deptSelect.append(new Option(deptName(id), id));
      deptLabel.append(deptSelect);

      const docLabel = document.createElement('label');
      docLabel.textContent = 'Review doctor';
      const docSelect = document.createElement('select');
      docSelect.setAttribute('aria-label', 'Review doctor');
      docLabel.append(docSelect);

      filterBar.append(deptLabel, docLabel);

      const step1 = document.createElement('p');
      step1.className = 'diagnostic-step';
      step1.textContent = 'Select a date';
      step1.hidden = true;
      const dateStrip = document.createElement('div');
      dateStrip.className = 'diagnostic-dates';
      dateStrip.setAttribute('role', 'group');
      dateStrip.setAttribute('aria-label', 'Available dates');
      dateStrip.hidden = true;

      const step2 = document.createElement('p');
      step2.className = 'diagnostic-step';
      step2.hidden = true;
      const grid = document.createElement('div');
      grid.className = 'diagnostic-grid';

      const syncDoctorFilter = () => {
        const selectedDept = deptSelect.value;
        docSelect.replaceChildren();
        if (!selectedDept) {
          const placeholder = new Option('Select doctor', '');
          placeholder.disabled = true;
          placeholder.selected = true;
          docSelect.append(placeholder);
          docSelect.disabled = true;
          return;
        }
        docSelect.disabled = false;
        const placeholder = new Option('Select doctor', '');
        placeholder.disabled = true;
        placeholder.selected = true;
        docSelect.append(placeholder);
        const matching = allOptions.filter(o => o.review?.departmentId === selectedDept);
        const docIds = [...new Set(matching.map(o => o.review?.doctorId).filter(Boolean))];
        for (const id of docIds) {
          const doc = doctors.find(d => d.doctorId === id);
          docSelect.append(new Option(doc?.name ?? id, id));
        }
      };

      const renderFiltered = () => {
        const selectedDept = deptSelect.value;
        const selectedDoc = docSelect.value;
        dateStrip.replaceChildren();
        grid.replaceChildren();
        if (!selectedDept || !selectedDoc) {
          step1.hidden = true;
          dateStrip.hidden = true;
          step2.hidden = true;
          return;
        }
        const filtered = allOptions.filter(o =>
          o.review?.departmentId === selectedDept &&
          o.review?.doctorId === selectedDoc);

        const byDay = new Map();
        for (const option of filtered) {
          const anchor = change ? option.review.startsAt : option.scan.startsAt;
          const key = indiaDayKey.format(new Date(anchor));
          if (!byDay.has(key)) byDay.set(key, { label: indiaDayLabel.format(new Date(anchor)), items: [] });
          byDay.get(key).items.push(option);
        }
        const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));

        if (!days.length) {
          step1.hidden = true;
          dateStrip.hidden = true;
          step2.hidden = false;
          step2.textContent = 'No matching slots';
          const empty = document.createElement('p');
          empty.className = 'diagnostic-hint';
          empty.textContent = 'No scan and review combinations match this selection.';
          grid.append(empty);
          return;
        }
        step1.hidden = false;
        dateStrip.hidden = false;
        step2.hidden = false;

        const renderDay = activeKey => {
          for (const btn of dateStrip.querySelectorAll('button')) {
            btn.setAttribute('aria-pressed', String(btn.dataset.day === activeKey));
          }
          const entry = byDay.get(activeKey);
          step2.textContent = `${entry.label} · ${entry.items.length} ${entry.items.length === 1 ? 'option' : 'options'} (IST)`;
          grid.replaceChildren();
          for (const option of entry.items) {
            const doctor = doctors.find(item => item.doctorId === option.review.doctorId);
            const reviewDeptLabel = deptName(option.review?.departmentId);
            const scanStr = indiaShortTime.format(new Date(option.scan.startsAt));
            const reviewStr = indiaShortTime.format(new Date(option.review.startsAt));
            const confirmText = option.existingAppointmentId
              ? `Book scan ${date(option.scan.startsAt)} and keep ${doctor?.name ?? 'doctor'} on ${date(option.review.startsAt)}?`
              : change
              ? `Move review to ${date(option.review.startsAt)}${doctor ? ` (${doctor.name})` : ''}?`
              : `Book scan on ${date(option.scan.startsAt)} and review on ${date(option.review.startsAt)}${doctor ? ` with ${doctor.name}` : ''}${reviewDeptLabel ? ` (${reviewDeptLabel})` : ''}?`;

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'diagnostic-option-card';

            const times = document.createElement('div');
            times.className = 'diagnostic-option-times';
            if (change) {
              const revPart = document.createElement('span');
              revPart.className = 'diag-slot';
              const revTag = document.createElement('b');
              revTag.textContent = 'REVIEW';
              const revVal = document.createElement('strong');
              revVal.textContent = reviewStr;
              revPart.append(revTag, revVal);
              times.append(revPart);
            } else {
              const scanPart = document.createElement('span');
              scanPart.className = 'diag-slot';
              const scanTag = document.createElement('b');
              scanTag.textContent = 'SCAN';
              const scanVal = document.createElement('strong');
              scanVal.textContent = scanStr;
              scanPart.append(scanTag, scanVal);

              const arrow = document.createElement('span');
              arrow.className = 'diag-arrow';
              arrow.setAttribute('aria-hidden', 'true');
              arrow.textContent = '→';

              const revPart = document.createElement('span');
              revPart.className = 'diag-slot';
              const revTag = document.createElement('b');
              revTag.textContent = 'REVIEW';
              const revVal = document.createElement('strong');
              revVal.textContent = reviewStr;
              revPart.append(revTag, revVal);

              times.append(scanPart, arrow, revPart);
            }

            const meta = document.createElement('div');
            meta.className = 'diagnostic-option-meta';
            const docWrap = document.createElement('span');
            docWrap.className = 'diagnostic-option-doctor';
            const docNameEl = document.createElement('b');
            docNameEl.textContent = doctor?.name ?? 'Doctor review';
            docWrap.append(docNameEl);
            const cta = document.createElement('small');
            cta.className = 'diagnostic-option-cta';
            cta.textContent = option.existingAppointmentId ? 'Keep visit →' : change ? 'Move →' : 'Book →';
            meta.append(docWrap, cta);

            btn.append(times, meta);
            btn.addEventListener('click', async () => {
              if (session !== current || entry.busy || !window.confirm(confirmText)) return;
              entry.busy=true;
              btn.disabled = true;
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
                btn.disabled = false;
              } finally {entry.busy=false;}
            });
            grid.append(btn);
          }
        };

        for (const [key, entry] of days) {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = 'booking-date';
          pill.dataset.day = key;
          const label = document.createElement('span');
          label.textContent = entry.label;
          const count = document.createElement('small');
          count.textContent = `${entry.items.length} ${entry.items.length === 1 ? 'slot' : 'slots'}`;
          pill.append(label, count);
          pill.addEventListener('click', () => renderDay(key));
          dateStrip.append(pill);
        }

        renderDay(days[0][0]);
      };

      deptSelect.addEventListener('change', () => {
        syncDoctorFilter();
        renderFiltered();
      });
      docSelect.addEventListener('change', renderFiltered);

      syncDoctorFilter();
      if (availableDeptIds.length > 0) container.append(filterBar);
      container.append(step1, dateStrip, step2, grid);
      renderFiltered();
    } catch (error) {
      if (session === current) {
        container.replaceChildren();
        const err = document.createElement('p');
        err.className = 'diagnostic-hint';
        err.textContent = error.message || 'Could not load available times.';
        container.append(err);
      }
    } finally {entry.busy=false;}
  })();
}

async function visitCard(order, appointments, current, doctors, { forBooking = false, departments = [] } = {}) {
  const card = document.createElement('article');
  card.className = 'card appointment-card';
  const statusLabel = order.requiresStaffFollowUp
    ? 'FOLLOW-UP NEEDED'
    : order.reviewNeedsReschedule
    ? 'RESCHEDULE REVIEW'
    : order.scan
    ? (order.review?.status ?? order.scan.status ?? 'SCHEDULED')
    : 'ORDER READY';
  const statusTone = order.requiresStaffFollowUp || order.reviewNeedsReschedule
    ? 'urgent'
    : order.scan ? 'confirmed' : 'pending';
  card.dataset.kind = 'diagnostic';
  card.dataset.tone = statusTone;
  card.append(appointmentHeader(
    forBooking ? 'DOCTOR-ORDERED DIAGNOSTIC' : 'DIAGNOSTIC ORDER',
    'Scan and doctor review',
    statusLabel,
    statusTone,
  ));
  const date = value => indiaTime.format(new Date(value)) + ' India time';
  const meta = document.createElement('dl');
  meta.className = 'appointment-meta';
  meta.append(appointmentMetaRow('Location', 'Diagnostic Centre · Ground Floor'));
  if (forBooking) meta.append(appointmentMetaRow('Visit format', '30-min scan → report → doctor review'));
  const linked = appointments.filter(row => row.diagnosticOrderId === order.orderId)
    .sort((a, b) => Date.parse(a.slot.startsAt) - Date.parse(b.slot.startsAt));
  for (const row of linked) {
    const doctor = doctors.find(item => item.doctorId === row.slot.doctorId);
    meta.append(appointmentMetaRow(
      row.kind === 'SCAN' ? 'Scan' : doctor?.name ?? 'Doctor review',
      date(row.slot.startsAt) + ' · ' + row.status,
    ));
  }
  const ready = order.report.actualReadyAt || order.report.expectedReadyAt;
  if (ready) {
    meta.append(appointmentMetaRow(order.report.actualReadyAt ? 'Report ready' : 'Report expected', date(ready)));
  }
  card.append(meta);
  if (order.requiresStaffFollowUp) {
    const note = document.createElement('p');
    note.className = 'appointment-note';
    note.textContent = 'Please contact reception about this visit.';
    card.append(note);
  } else if (!order.scan || order.reviewNeedsReschedule) {
    const path = '/diagnostic-orders/' + encodeURIComponent(order.orderId);
    const change = Boolean(order.scan);
    if (forBooking) {
      const slotArea = document.createElement('div');
      slotArea.className = 'diagnostic-picker-inline';
      card.append(slotArea);
      void renderDiagnosticPicker(slotArea, { order, appointments, current, doctors, departments, path, change });
    } else {
      const picker = document.createElement('details');
      picker.className = 'diagnostic-picker';
      const summary = document.createElement('summary');
      summary.textContent = 'Choose a new review time';
      const optionsWrap = document.createElement('div');
      picker.append(summary, optionsWrap);
      let loaded = false;
      picker.addEventListener('toggle', () => {
        if (!picker.open || loaded) return;
        loaded = true;
        void renderDiagnosticPicker(optionsWrap, { order, appointments, current, doctors, departments, path, change });
      });
      card.append(picker);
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
    const bookingSection = document.querySelector('#diagnostic-booking-section');
    const unscheduledOrders = orders.filter(order => !order.scan && !order.requiresStaffFollowUp);
    const bookedOrders = orders.filter(order => order.scan || order.requiresStaffFollowUp);
    const visits = await Promise.all(bookedOrders.map(order => visitCard(order, appointments, current, doctors, { departments })));
    const bookingCards = await Promise.all(unscheduledOrders.map(order => visitCard(order, appointments, current, doctors, { forBooking: true, departments })));
    if (current !== session) return;
    if (bookingSection) {
      bookingSection.hidden = !bookingCards.length;
      bookingSection.replaceChildren(...bookingCards);
    }
    list.replaceChildren();
    visits.forEach((card, index) => {
      const order = bookedOrders[index];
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
      card.className = 'card appointment-card';
      card.dataset.appointmentId=appointment.appointmentId;
      const titleText = doctor?.name ?? appointment.kind;
      const tone = appointment.status === 'CONFIRMED' ? 'confirmed' : appointment.status === 'CANCELLED' ? 'cancelled' : 'pending';
      card.dataset.kind = 'consultation';
      card.dataset.tone = tone;
      card.append(appointmentHeader(appointment.kind, titleText, appointment.status, tone));
      const meta = document.createElement('dl');
      meta.className = 'appointment-meta';
      meta.append(appointmentMetaRow('Date & time', appointment.slot.startsAt, true));
      const locationText = [department?.name, department?.location].filter(Boolean).join(' · ');
      if (locationText) meta.append(appointmentMetaRow('Location', locationText));
      card.append(meta);
      const upcoming = appointment.status !== 'CANCELLED' && Date.parse(appointment.slot.startsAt) > appointmentNow();
      if (appointment.status === 'CONFIRMED' && upcoming) {
        const reschedule=consultationRescheduler(appointment,doctor,current);
        reschedule.button.classList.add('secondary');
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'Cancel appointment';
        const formattedTime = indiaTime.format(new Date(appointment.slot.startsAt)) + ' India time';
        cancel.addEventListener('click', async () => {
          if (current !== session) return;
          if (!window.confirm(`Cancel the appointment with ${titleText} on ${formattedTime}?`)) return;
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
    const {mountAccountAuth}=await import('./account-auth.js?v=auto-logout');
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
