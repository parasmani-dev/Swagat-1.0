const apiOrigin = window.SWAGAT_API_ORIGIN || '/v1';
const status = document.querySelector('#status');
const patientToken = () => window.localStorage.getItem('swagat.patient.accessToken');
async function api(path, options = {}) {
  const response = await fetch(apiOrigin + path, { ...options, ...(options.body ? { body: JSON.stringify(options.body) } : {}), headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(patientToken() ? { authorization: 'Bearer ' + patientToken() } : {}), ...options.headers } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Request failed');
  return data;
}
function showError(error) { status.textContent = error.message; status.className = 'notice error'; }
document.querySelector('#load-directory').addEventListener('click', async () => { try { const departments = await api('/directory/departments'); document.querySelector('#directory').innerHTML = '<ul>' + departments.map(department => `<li>${department.name}</li>`).join('') + '</ul>'; status.textContent = 'Directory loaded from the shared Swagat API.'; status.className = 'notice success'; } catch (error) { showError(error); } });
document.querySelector('#start-verification').addEventListener('click', async () => { const patientId = document.querySelector('#patient-id').value.trim(); if (!/^\d+$/.test(patientId)) { showError(new Error('Enter a numeric patient ID.')); return; } try { const challenge = await api('/verification/challenges', { method: 'POST', body: { patientId } }); document.querySelector('#verification').innerHTML = '<label>Verification code<input id="verification-code" inputmode="numeric" placeholder="6 digits"></label><button id="confirm-verification">Verify patient</button>'; document.querySelector('#confirm-verification').addEventListener('click', async () => { try { const session = await api('/verification/confirm', { method: 'POST', body: { challengeId: challenge.challengeId, code: document.querySelector('#verification-code').value.trim() } }); window.localStorage.setItem('swagat.patient.accessToken', session.accessToken); document.querySelector('#appointment-card').classList.add('visible'); await loadAppointments(); status.textContent = 'Patient verified. Private services are available.'; status.className = 'notice success'; } catch (error) { showError(error); } }); status.textContent = 'Verification challenge created. Enter the code sent to the registered mobile.'; } catch (error) { showError(error); } });
const slotList = document.querySelector('#slots');
const appointmentList = document.querySelector('#appointment');
let slotRequest = 0;
async function loadAppointments() {
  const appointments = await api('/appointments');
  appointmentList.replaceChildren();
  for (const appointment of appointments) {
    const row = document.createElement('p');
    const time = appointment.slot?.startsAt;
    row.textContent = time ? appointment.status + ' · ' + new Date(time).toLocaleString() : appointment.status;
    if (appointment.status === 'CONFIRMED' && (!appointment.kind || appointment.kind === 'CONSULTATION')) {
      const reschedule = document.createElement('button');
      reschedule.textContent = 'Reschedule';
      reschedule.addEventListener('click', () => loadSlots(appointment).catch(showError));
      row.append(' ', reschedule);
    }
    appointmentList.append(row);
  }
}

async function loadSlots(appointment) {
  if (!patientToken()) throw new Error('Verify your patient ID first.');
  const request = ++slotRequest;
  slotList.replaceChildren();
  const doctors = appointment?.slot?.doctorId ? null : await api('/directory/doctors?departmentId=general');
  const doctorId = appointment?.slot?.doctorId ?? doctors[0]?.doctorId;
  const slots = doctorId ? await api('/slots?doctorId=' + encodeURIComponent(doctorId)) : [];
  if (request !== slotRequest) return;
  if (!slots.length) slotList.textContent = 'No times are available.';
  for (const slot of slots) {
    const button = document.createElement('button');
    const time = new Date(slot.startsAt).toLocaleString();
    button.textContent = (appointment ? 'Reschedule to ' : 'Book ') + time;
    const key = crypto.randomUUID();
    button.addEventListener('click', async () => {
      for (const choice of slotList.querySelectorAll('button')) choice.disabled = true;
      try {
        const path = appointment ? '/appointments/' + encodeURIComponent(appointment.appointmentId) + '/reschedule' : '/appointments';
        await api(path, {
          method: 'POST', body: { slotId: slot.slotId, confirmedByPatient: true },
          headers: { 'idempotency-key': key },
        });
        if (request === slotRequest) slotList.replaceChildren();
        await loadAppointments();
        status.textContent = appointment ? 'Appointment rescheduled.' : 'Appointment confirmed.';
        status.className = 'notice success';
      } catch (error) {
        showError(error);
        if (request === slotRequest) {
          for (const choice of slotList.querySelectorAll('button')) choice.disabled = false;
        }
      }
    });
    slotList.append(button);
  }
}

document.querySelector('#load-slots').addEventListener('click', () => loadSlots().catch(showError));
