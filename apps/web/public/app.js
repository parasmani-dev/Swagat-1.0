const apiOrigin = window.SWAGAT_API_ORIGIN || 'http://127.0.0.1:4100/v1';
const status = document.querySelector('#status');
const directory = document.querySelector('#directory');
const appointment = document.querySelector('#appointment');
const patientToken = window.localStorage.getItem('swagat.patient.accessToken');
async function api(path, options = {}) {
  const response = await fetch(apiOrigin + path, { ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(patientToken ? { authorization: 'Bearer ' + patientToken } : {}), ...options.headers } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Request failed');
  return data;
}
function showError(error) { status.textContent = error.message; status.className = 'notice error'; }
document.querySelector('#load-directory').addEventListener('click', async () => { try { const departments = await api('/directory/departments'); directory.innerHTML = '<ul>' + departments.map(department => `<li>${department.name}</li>`).join('') + '</ul>'; status.textContent = 'Directory loaded from the shared Swagat API.'; status.className = 'notice success'; } catch (error) { showError(error); } });
document.querySelector('#load-appointment').addEventListener('click', async () => { const id = document.querySelector('#appointment-id').value.trim(); if (!id) { showError(new Error('Enter an appointment reference.')); return; } try { const result = await api('/appointments/' + encodeURIComponent(id)); appointment.innerHTML = `<p><strong>${result.status}</strong><br>Slot: ${result.slotId}</p>`; status.textContent = 'Appointment loaded for the verified patient session.'; status.className = 'notice success'; } catch (error) { showError(error); } });
