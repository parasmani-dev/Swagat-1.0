const apiOrigin = window.SWAGAT_API_ORIGIN || 'http://127.0.0.1:4100/v1';
const status = document.querySelector('#status');
const patientToken = () => window.localStorage.getItem('swagat.patient.accessToken');
async function api(path, options = {}) {
  const response = await fetch(apiOrigin + path, { ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(patientToken() ? { authorization: 'Bearer ' + patientToken() } : {}), ...options.headers } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Request failed');
  return data;
}
function showError(error) { status.textContent = error.message; status.className = 'notice error'; }
document.querySelector('#load-directory').addEventListener('click', async () => { try { const departments = await api('/directory/departments'); document.querySelector('#directory').innerHTML = '<ul>' + departments.map(department => `<li>${department.name}</li>`).join('') + '</ul>'; status.textContent = 'Directory loaded from the shared Swagat API.'; status.className = 'notice success'; } catch (error) { showError(error); } });
document.querySelector('#patient-sign-in').addEventListener('click', async () => {
  const patientId = document.querySelector('#patient-id').value.trim();
  if (!/^\d+$/.test(patientId)) { showError(new Error('Enter a numeric patient ID.')); return; }
  window.localStorage.removeItem('swagat.patient.accessToken');
  try {
    const session = await api('/patient-sessions', { method: 'POST', body: { patientId } });
    window.localStorage.setItem('swagat.patient.accessToken', session.accessToken);
    document.querySelector('#appointment-card').classList.add('visible');
    status.textContent = 'Signed in to the synthetic patient account.';
    status.className = 'notice success';
  } catch (error) { showError(error); }
});
document.querySelector('#load-slots').addEventListener('click', async () => { if (!patientToken()) { showError(new Error('Sign in with your patient ID first.')); return; } try { const doctors = await api('/directory/doctors?departmentId=general'); const slots = await api('/slots?doctorId=' + encodeURIComponent(doctors[0].doctorId)); document.querySelector('#slots').innerHTML = slots.map(slot => `<button class="slot" data-slot="${slot.slotId}">${new Date(slot.startsAt).toLocaleString()}</button>`).join(''); document.querySelectorAll('.slot').forEach(button => button.addEventListener('click', async () => { try { const result = await api('/appointments', { method: 'POST', body: { slotId: button.dataset.slot, confirmedByPatient: true }, headers: { 'idempotency-key': 'portal-' + button.dataset.slot } }); document.querySelector('#appointment').innerHTML = `<p><strong>${result.status}</strong><br>Appointment: ${result.appointmentId}<br>Slot: ${result.slotId}</p>`; status.textContent = 'Appointment confirmed.'; status.className = 'notice success'; } catch (error) { showError(error); } })); } catch (error) { showError(error); } });
