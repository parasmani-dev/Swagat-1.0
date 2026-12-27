const apiOrigin = window.SWAGAT_API_ORIGIN || '/patient-api';
const status = document.querySelector('#status');
let session;
let challengeId;
let pinMode = false;
let diagnostics = false;
const auth = document.querySelector('#auth-card');
const form = document.querySelector('#sign-in');
const patientId = document.querySelector('#patient-id');
const code = document.querySelector('#verification-code');
const submit = document.querySelector('#submit');
const signOut = document.querySelector('#sign-out');
async function api(path, options = {}) {
  const response = await fetch(apiOrigin + path, {
    ...options,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(session ? { authorization: 'Bearer ' + session.accessToken } : {}),
      ...options.headers,
    },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Request failed');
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
      && Date.parse(row.slot.startsAt) > Date.now());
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
        appointments.some(row => row.appointmentId === order.review.appointmentId && Date.parse(row.slot.startsAt) <= Date.now()));
      (past ? historyList : list).append(card);
    });
    appointments.sort((a, b) => Date.parse(a.slot.startsAt) - Date.parse(b.slot.startsAt));
    for (const appointment of appointments) {
      if (appointment.patientId !== session.patientId || appointment.diagnosticOrderId) continue;
      const doctor = doctors.find(item => item.doctorId === appointment.slot.doctorId);
      const department = departments.find(item => item.departmentId === doctor?.departmentId);
      const card = document.createElement('article');
      card.className = 'card';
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
      const upcoming = appointment.status !== 'CANCELLED' && Date.parse(time.dateTime) > Date.now();
      if (appointment.status === 'CONFIRMED' && upcoming) {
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
        const call = document.createElement('a');
        call.href = 'tel:08040270332';
        call.textContent = 'Call agent to cancel · 080 402 70332';
        const actions = document.createElement('div');
        actions.className = 'appointment-actions';
        actions.append(cancel, call);
        const instructions = document.createElement('p');
        instructions.textContent = pinMode ? 'Check the appointment details and say yes to confirm cancellation.' :
          `The agent cancels a matching appointment immediately. Check the details before saying “Cancel my appointment with ${title.textContent} on ${time.textContent}.” Then refresh appointments.`;
        if (pinMode || session.patientId === '100001') {
          card.append(actions, instructions);
        } else {
          card.append(cancel);
        }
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
fetch('/patient-mode').then(response => response.json()).then(mode => {
  if (mode.message) throw new Error(mode.message);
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
}).catch(showError);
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
});
