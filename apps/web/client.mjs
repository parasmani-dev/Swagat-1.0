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
    diagnosticOrders: () => request('/diagnostic-orders'),
    diagnosticOrder: (orderId) => request('/diagnostic-orders/' + encodeURIComponent(orderId)),
    diagnosticSlots: (orderId) => request('/diagnostic-orders/' + encodeURIComponent(orderId) + '/slots'),
    cancelDiagnostic: (orderId, scope, reason, requestKey, expectedSlots = {}) => request('/diagnostic-orders/' + encodeURIComponent(orderId) + '/cancel', {
      method: 'POST', body: { scope, confirmedByPatient: true, ...(reason ? { reason } : {}), ...(expectedSlots.scan ? { expectedScanSlotId: expectedSlots.scan } : {}), ...(expectedSlots.review ? { expectedReviewSlotId: expectedSlots.review } : {}) }, requestKey,
    }),
    approveReview: (orderId, approvalId, slotId, requestKey) => request('/diagnostic-orders/' + encodeURIComponent(orderId) + '/review/reschedule', {
      method: 'POST', body: { slotId, approvalId, confirmedByPatient: true }, requestKey,
    }),
    messagingConsent: () => request('/notifications/preferences'),
    updateMessagingConsent: (body) => request('/notifications/preferences', { method: 'PATCH', body }),
    appointments: () => request('/appointments'),
    cancelAppointment: (appointmentId, reason, requestKey, expectedSlotId) => request('/appointments/' + encodeURIComponent(appointmentId) + '/cancel', {
      method: 'POST', body: { confirmedByPatient: true, ...(reason ? { reason } : {}), ...(expectedSlotId ? { expectedSlotId } : {}) }, requestKey,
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
    pendingEvents: (kind) => request('/notifications/events/pending?kind=' + encodeURIComponent(kind)),
    consent: (patientId) => request('/notifications/consent/' + encodeURIComponent(patientId)),
    recipient: (patientId) => request('/notifications/recipient/' + encodeURIComponent(patientId)),
    appointmentNotificationRoute: (eventId) => request('/notifications/appointment-events/' + encodeURIComponent(eventId) + '/route'),
    claimAppointmentNotification: (eventId, permanent) => request(
      '/notifications/appointment-events/' + encodeURIComponent(eventId) + '/claim' + (permanent ? '?dispatch=meta' : ''),
      { method: 'POST' },
    ),
    reportDelayRoute: (eventId) => request('/notifications/report-delays/' + encodeURIComponent(eventId) + '/route'),
    claimReportDelay: (eventId, permanent) => request(
      '/notifications/report-delays/' + encodeURIComponent(eventId) + '/claim' + (permanent ? '?dispatch=meta' : ''),
      { method: 'POST' },
    ),
    reportDelayCallback: (eventId) => request('/notifications/report-delays/' + encodeURIComponent(eventId) + '/callback', { method: 'POST' }),
    recordMetaStatus: (messageId, status) => request('/notifications/whatsapp/status', {
      method: 'POST', body: { messageId, status },
    }),
    recordDelivery: (eventId, status, messageId) => request('/notifications/deliveries', {
      method: 'POST', body: { eventId, status, ...(messageId && { messageId }) },
    }),
  };
}
