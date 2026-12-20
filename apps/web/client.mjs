// Use through web server routes during development. Keep service and staff
// credentials in server-side code. The mock API binds to loopback.
export function createApiClient({ baseUrl = 'http://127.0.0.1:4100/v1', token, fetcher = fetch } = {}) {
  return async function request(path, { method = 'GET', body, requestKey } = {}) {
    const response = await fetcher(baseUrl + path, {
      method,
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(requestKey ? { 'idempotency-key': requestKey } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.message), { status: response.status, code: result.code });
    return result;
  };
}

export function createPatientApi({ baseUrl, accessToken, fetcher } = {}) {
  const request = createApiClient({ baseUrl, token: accessToken, fetcher });
  return {
    departments: () => request('/directory/departments'),
    doctors: (departmentId) => request('/directory/doctors?departmentId=' + encodeURIComponent(departmentId)),
    slots: (doctorId) => request('/slots?doctorId=' + encodeURIComponent(doctorId)),
    book: (slotId, requestKey) => request('/appointments', {
      method: 'POST', body: { slotId, confirmedByPatient: true }, requestKey,
    }),
    appointment: (appointmentId) => request('/appointments/' + encodeURIComponent(appointmentId)),
    reschedule: (appointmentId, slotId, requestKey) => request('/appointments/' + encodeURIComponent(appointmentId) + '/reschedule', {
      method: 'POST', body: { slotId, confirmedByPatient: true }, requestKey,
    }),
  };
}

export function createPatientAuthApi({ baseUrl, fetcher } = {}) {
  const request = createApiClient({ baseUrl, fetcher });
  return {
    startVerification: (patientId) => request('/verification/challenges', { method: 'POST', body: { patientId } }),
    confirmVerification: (challengeId, code) => request('/verification/confirm', { method: 'POST', body: { challengeId, code } }),
  };
}

export function createNotificationApi({ baseUrl = 'http://127.0.0.1:4100/v1', serviceToken = 'mock-service', fetcher } = {}) {
  const request = createApiClient({ baseUrl, token: serviceToken, fetcher });
  return {
    events: () => request('/notifications/events'),
    consent: (patientId) => request('/notifications/consent/' + encodeURIComponent(patientId)),
    recipient: (patientId) => request('/notifications/recipient/' + encodeURIComponent(patientId)),
    recordDelivery: (eventId, status) => request('/notifications/deliveries', {
      method: 'POST', body: { eventId, status },
    }),
  };
}
