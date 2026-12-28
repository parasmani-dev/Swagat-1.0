const string = { type: 'string', minLength: 1 };
const id = { type: 'string', pattern: '^[0-9]+$' };
const voicePin = { type: 'string', maxLength: 6, pattern: '^[0-9]{6}$' };
const date = { type: 'string', format: 'date' };
const timestamp = { type: 'string', format: 'date-time' };
const boolean = { type: 'boolean' };
const ref = (name) => ({ $ref: '#/components/schemas/' + name });
const list = (name) => ({ type: 'array', items: ref(name) });
const choice = (...values) => ({ type: 'string', enum: values });
const object = (properties, required = Object.keys(properties)) =>
  ({ type: 'object', additionalProperties: false, required, properties });
const memoryFields = {
  stage: choice('doctor_choice', 'date', 'slots', 'confirm', 'done'),
  doctorId: string, departmentId: string, day: date,
  time: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
  bookedSlot: string, reviewSlot: string,
};

export const schemas = {
  VoiceMemory: object(memoryFields, []),
  VoiceCheckpoint: object(memoryFields, ['stage']),
  ScheduleUpload: object({csv:{...string,maxLength:2000000}}),
  ScheduleSync: object({csv:{...string,maxLength:2000000},validationToken:string}),
  ScheduleValidation: object({valid:boolean,rows:{type:'number'},changedSlots:{type:'number'},booked:{type:'number'},validationToken:string}),
  ScheduleSynced: object({synced:boolean,changedSlots:{type:'number'}}),
  TriageNurse: object({staffId:string,name:string,enabled:boolean,coverageDepartmentIds:{type:'array',items:string},dutyStatus:choice('NOT_CONFIGURED')}),
  HospitalOverview: object({hospital:{type:'object',additionalProperties:true},departments:{type:'array',items:{type:'object',additionalProperties:true}},doctors:{type:'array',items:{type:'object',additionalProperties:true}},nurses:list('TriageNurse'),directory:{type:'array',items:{type:'object',additionalProperties:true}},patients:{type:'array',items:ref('Patient')},reservations:{type:'array',items:object({appointment_id:string,patient_id:string,slot_id:string,status:string})},slots:{type:'array',items:{type:'object',additionalProperties:true}},bookings:{type:"array",items:{type:"object",additionalProperties:true}},events:{type:'array',items:{type:'object',additionalProperties:true}},storage:string,csv:string}),
  Registration: object({ name: string, dateOfBirth: date, gender: string, mobile: { type: 'string', pattern: '^\\+[1-9][0-9]{7,14}$' } }),
  Patient: object({ patientId: id, name: string }),
  VerificationStart: object({ patientId: id }),
  Challenge: object({ challengeId: string }),
  Verification: object({ challengeId: string, code: { type: 'string', pattern: '^[0-9]{6}$' } }),
  PatientSession: object({ patientId: id, accessToken: string }),
  VoicePinIdentityCheck: object({ patientId: id, dateOfBirth: date, identityCheck: { const: 'IN_PERSON_PHOTO_ID' } }),
  VoicePinGrant: object({ verificationId: string }),
  VoicePin: object({ patientId: id, pin: voicePin, verificationId: {
    type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
  } }),
  VoiceCall: object({ callId: string }),
  VoiceVerification: object({ callId: string, patientId: id, pin: voicePin }),
  VoiceAcknowledgement: object({ ok: { const: true } }),
  Location: object({ departmentId: string, name: string, floor: string, wing: string }),
  EmergencyDirectory: object({ location: string, operatingHours: string, onDuty: { type: 'array', items: string } }),
  DirectoryService: object({ serviceId: string, name: string, kind: string, durationMinutes: { type: 'integer' } }),
  Department: object({ departmentId: string, name: string, location: string, services: list('DirectoryService') }),
  Doctor: object({ doctorId: string, departmentId: string, name: string, designation: string, serviceIds: { type: 'array', items: string } }),
  Slot: object({ slotId: string, doctorId: string, startsAt: timestamp, endsAt: timestamp }),
  Booking: object({ slotId: string, confirmedByPatient: { const: true } }),
  Appointment: object({ appointmentId: string, patientId: id, slotId: string,
    status: choice('CONFIRMED', 'PENDING', 'CANCELLED') }),
  Cancellation: object({ confirmedByPatient: { const: true }, expectedSlotId: string, reason: { ...string, maxLength: 500 } }, ['confirmedByPatient']),
  DiagnosticCancellation: object({ scope: choice('SCAN', 'REVIEW', 'BOTH'), confirmedByPatient: { const: true }, expectedScanSlotId: string, expectedReviewSlotId: string, reason: { ...string, maxLength: 500 } }, ['scope', 'confirmedByPatient']),
  AppointmentSummary: object({ appointmentId: string, patientId: id, slotId: string, status: choice('CONFIRMED', 'PENDING', 'CANCELLED'), slot: ref('Slot'), kind: choice('CONSULTATION', 'SCAN', 'REVIEW'), diagnosticOrderId: { type: ['string', 'null'] } }),
  EscalationInput: object({
    summary: string, priority: choice('ROUTINE', 'SENSITIVE', 'EMERGENCY'), callId: string, departmentId: string, browserStartedAt: timestamp,
  }, ['summary', 'priority', 'callId']),
  Assignment: object({ assigneeId: string }),
  EscalationTransition: object({ status: choice('ACCEPTED', 'RESOLVED') }),
  Escalation: object({ caseId: string, summary: string, priority: choice('ROUTINE', 'SENSITIVE', 'EMERGENCY'),
    departmentId: { type: ['string', 'null'] }, callId: string, status: choice('OPEN', 'ASSIGNED', 'ACCEPTED', 'RESOLVED'), assigneeId: { type: ['string', 'null'] },
    ...Object.fromEntries(['browserStartedAt', 'browserEndedAt', 'requestedAt', 'assignedAt', 'acceptedAt', 'resolvedAt']
      .map(key => [key, { anyOf: [timestamp, { type: 'null' }] }])),
  }, ['caseId', 'summary', 'priority', 'callId', 'status', 'assigneeId']),
  AppointmentEvent: object({
    eventId: string, type: choice('appointment.confirmed', 'appointment.rescheduled', 'appointment.cancelled'),
    appointmentId: string, patientId: id, occurredAt: timestamp,
  }),
  ReportDelayEvent: object({ eventId: string, type: choice('report.delayed'), appointmentId: string, patientId: id, occurredAt: timestamp, orderId: string, approvalId: { type: ['string', 'null'] }, expectedReadyAt: timestamp, reviewNeedsReschedule: boolean }),
  NotificationEvent: { oneOf: [ref('AppointmentEvent'), ref('ReportDelayEvent')] },
  ReviewApproval: object({ approvalId: string, status: choice('AWAITING_PATIENT', 'APPROVED', 'SUPERSEDED', 'NO_LONGER_REQUIRED'), originalSlotId: string, readyAt: timestamp, createdAt: timestamp, approvedSlotId: { type: ['string', 'null'] }, approvedAt: { anyOf: [timestamp, { type: 'null' }] } }),
  ReviewReschedule: object({ slotId: string, confirmedByPatient: { const: true }, approvalId: string }, ['slotId', 'confirmedByPatient']),
  MessagingConsent: object({ whatsappOptIn: boolean, smsOptIn: boolean }),
  AppointmentNotificationRoute: object({ channel: choice('WHATSAPP', 'NONE'), recipient: { type: ['string', 'null'] }, reason: { type: ['string', 'null'] } }),
  ReportDelayRoute: object({ channel: choice('WHATSAPP', 'SMS', 'CALLBACK', 'NONE'), recipient: { type: ['string', 'null'] }, callbackCaseId: { type: ['string', 'null'] }, reason: { type: ['string', 'null'] } }),
  CallbackCase: object({ caseId: string }),
  DeliveryReceipt: object({ eventId: string, status: choice('SENT', 'DELIVERED', 'READ', 'FAILED') }),
  DeliveryReceiptInput: object({ eventId: string, status: choice('SENT', 'DELIVERED', 'FAILED'), messageId: { ...string, maxLength: 512 } }, ['eventId', 'status']),
  MetaDeliveryStatus: object({ messageId: { ...string, maxLength: 512 }, status: choice('SENT', 'DELIVERED', 'READ', 'FAILED') }),
  WebhookAccepted: object({ success: { const: true } }),
  Consent: object({ whatsappOptIn: boolean }),
  NotificationRecipient: object({ recipient: { anyOf: [{ type: 'string', pattern: '^\\+[1-9][0-9]{7,14}$' }, { type: 'null' }] } }),
  DiagnosticBooking: object({ scanSlotId: string, reviewSlotId: string, expectedReadyAt: timestamp, confirmedByPatient: { const: true }, existingAppointmentId: string },
    ['scanSlotId', 'confirmedByPatient']),
  ReportUpdate: object({ status: choice('IN_PROGRESS', 'PROCESSING', 'DELAYED', 'READY', 'REQUIRES_STAFF_REVIEW', 'CANCELLED'), expectedReadyAt: timestamp, actualReadyAt: timestamp, delayReason: string }, ['status']),
  DiagnosticReport: object({ orderExternalId: string, status: choice('ORDERED', 'SCHEDULED', 'IN_PROGRESS', 'PROCESSING', 'DELAYED', 'READY', 'REQUIRES_STAFF_REVIEW', 'CANCELLED'), expectedReadyAt: { anyOf: [timestamp, { type: 'null' }] }, actualReadyAt: { anyOf: [timestamp, { type: 'null' }] }, updatedAt: timestamp, isEstimate: boolean, delayReason: string }, ['orderExternalId', 'status', 'expectedReadyAt', 'actualReadyAt', 'updatedAt', 'isEstimate']),
  DiagnosticOrder: object({ orderId: string, patientId: id, report: ref('DiagnosticReport'), scan: { anyOf: [ref('Appointment'), { type: 'null' }] }, review: { anyOf: [ref('Appointment'), { type: 'null' }] }, reviewNeedsReschedule: boolean, requiresStaffFollowUp: boolean, staffFollowUpCaseId: { type: ['string', 'null'] }, reviewApproval: { anyOf: [ref('ReviewApproval'), { type: 'null' }] } }),
  DiagnosticSlot: object({ slotId: string, doctorId: string, serviceId: choice('scan', 'review'), startsAt: timestamp, endsAt: timestamp }),
  Error: object({ code: string, message: string }),
};

// Method, path, operation ID, response schema, options.
export const operations = [
  ['GET','/staff/hospital','hospitalOverview','HospitalOverview',{auth:'supervisor',postgresOnly:true}],
  ['POST','/staff/schedule/validate','validateSchedule','ScheduleValidation',{auth:'supervisor',input:'ScheduleUpload',postgresOnly:true}],
  ['POST','/staff/schedule/sync','syncSchedule','ScheduleSynced',{auth:'supervisor',input:'ScheduleSync',postgresOnly:true}],
  ['POST', '/patients', 'registerPatient', 'Patient', { input: 'Registration', success: 201 }],
  ['POST', '/verification/challenges', 'startVerification', 'Challenge', { input: 'VerificationStart', success: 201 }],
  ['POST', '/verification/confirm', 'verifyPatient', 'PatientSession', { input: 'Verification' }],
  ['POST', '/staff/voice-pin/verify-identity', 'verifyPinEnrollmentIdentity', 'VoicePinGrant', { auth: 'pin-reception', input: 'VoicePinIdentityCheck' }],
  ['POST', '/staff/voice-pin', 'setVoicePin', 'VoiceAcknowledgement', { auth: 'pin-reception', input: 'VoicePin' }],
  ['POST', '/voice/calls', 'openVoiceCall', 'VoiceCall', { auth: 'service', postgresOnly: true, success: 201 }],
  ['POST', '/voice/verify', 'verifyVoicePin', 'PatientSession', { auth: 'service', input: 'VoiceVerification', postgresOnly: true }],
  ['POST', '/voice/end', 'closeVoiceCall', 'VoiceAcknowledgement', { auth: 'service', input: 'VoiceCall', postgresOnly: true }],
  ['GET', '/voice/memory', 'readVoiceMemory', 'VoiceMemory', { auth: 'patient', voiceOnly: true }],
  ['POST', '/voice/memory', 'saveVoiceMemory', 'VoiceAcknowledgement', { auth: 'patient', voiceOnly: true, input: 'VoiceCheckpoint' }],
  ['GET', '/directory/departments', 'listDepartments', 'Department', { array: true }],
  ['GET', '/directory/locations', 'listLocations', 'Location', { array: true }],
  ['GET', '/directory/emergency', 'getEmergencyDirectory', 'EmergencyDirectory', {}],
  ['GET', '/directory/doctors', 'listDoctors', 'Doctor', { array: true, query: 'departmentId' }],
  ['GET', '/slots', 'listSlots', 'Slot', { array: true, query: 'doctorId' }],
  ['GET', '/appointments', 'listAppointments', 'AppointmentSummary', { auth: 'patient', array: true }],
  ['POST', '/appointments', 'bookAppointment', 'Appointment', { input: 'Booking', auth: 'patient', key: true, success: 201 }],
  ['GET', '/appointments/{appointmentId}', 'getAppointment', 'Appointment', { auth: 'patient' }],
  ['POST', '/appointments/{appointmentId}/cancel', 'cancelAppointment', 'Appointment', { input: 'Cancellation', auth: 'patient', key: true }],
  ['POST', '/appointments/{appointmentId}/reschedule', 'rescheduleAppointment', 'Appointment', { input: 'Booking', auth: 'patient', key: true }],
  ['GET', '/diagnostic-orders', 'listDiagnosticOrders', 'DiagnosticOrder', { auth: 'patient', array: true, postgresOnly: true }],
  ['GET', '/diagnostic-orders/{orderId}', 'getDiagnosticOrder', 'DiagnosticOrder', { auth: 'patient', postgresOnly: true }],
  ['GET', '/diagnostic-orders/{orderId}/slots', 'listDiagnosticSlots', 'DiagnosticSlot', { auth: 'patient', array: true, postgresOnly: true }],
  ['POST', '/diagnostic-orders/{orderId}/book', 'bookDiagnostic', 'DiagnosticOrder', { auth: 'patient', input: 'DiagnosticBooking', key: true, success: 201, postgresOnly: true }],
  ['POST', '/diagnostic-orders/{orderId}/report', 'updateDiagnosticReport', 'DiagnosticOrder', { auth: 'service', input: 'ReportUpdate', postgresOnly: true }],
  ['POST', '/diagnostic-orders/{orderId}/cancel', 'cancelDiagnostic', 'DiagnosticOrder', { auth: 'patient', input: 'DiagnosticCancellation', key: true, postgresOnly: true }],
  ['POST', '/diagnostic-orders/{orderId}/review/reschedule', 'rescheduleDiagnosticReview', 'DiagnosticOrder', { auth: 'patient', input: 'ReviewReschedule', key: true, postgresOnly: true }],
  ['POST', '/escalations', 'createEscalation', 'Escalation', { input: 'EscalationInput', auth: 'service', success: 201 }],
  ['POST', '/escalations/browser-call-ended', 'endBrowserHandoff', 'VoiceAcknowledgement', { input: 'VoiceCall', auth: 'service' }],
  ['POST', '/escalations/browser-call-cancel', 'cancelBrowserHandoff', 'VoiceAcknowledgement', { input: 'VoiceCall', auth: 'service' }],
  ['GET', '/escalations/{caseId}/voice-status', 'getVoiceEscalation', 'Escalation', { auth: 'service' }],
  ['GET', '/escalations', 'listEscalations', 'Escalation', { auth: 'staff', array: true }],
  ['GET', '/escalations/{caseId}/callback-contact', 'getCallbackContact', 'NotificationRecipient', { auth: 'triage', postgresOnly: true }],
  ['POST', '/escalations/{caseId}/assign', 'assignEscalation', 'Escalation', { input: 'Assignment', auth: 'supervisor' }],
  ['PATCH', '/escalations/{caseId}', 'updateEscalationStatus', 'Escalation', { input: 'EscalationTransition', auth: 'triage' }],
  ['GET', '/notifications/events', 'listNotificationEvents', 'NotificationEvent', { auth: 'service', array: true }],
  ['GET', '/notifications/events/pending', 'listPendingNotificationEvents', 'NotificationEvent', { auth: 'service', postgresOnly: true, array: true, query: 'kind' }],
  ['GET', '/notifications/consent/{patientId}', 'getNotificationConsent', 'Consent', { auth: 'service' }],
  ['GET', '/notifications/recipient/{patientId}', 'getNotificationRecipient', 'NotificationRecipient', { auth: 'service' }],
  ['PATCH', '/notifications/consent/{patientId}', 'updateNotificationConsent', 'Consent', { auth: 'patient', input: 'Consent' }],
  ['GET', '/notifications/preferences', 'getMessagingConsent', 'MessagingConsent', { auth: 'patient', postgresOnly: true }],
  ['PATCH', '/notifications/preferences', 'updateMessagingConsent', 'MessagingConsent', { auth: 'patient', input: 'MessagingConsent', postgresOnly: true }],
  ['GET', '/notifications/appointment-events/{eventId}/route', 'getAppointmentNotificationRoute', 'AppointmentNotificationRoute', { auth: 'service' }],
  ['POST', '/notifications/appointment-events/{eventId}/claim', 'claimAppointmentNotification', 'AppointmentNotificationRoute', { auth: 'service', query: 'dispatch' }],
  ['GET', '/notifications/report-delays/{eventId}/route', 'getReportDelayRoute', 'ReportDelayRoute', { auth: 'service', postgresOnly: true }],
  ['POST', '/notifications/report-delays/{eventId}/claim', 'claimReportDelay', 'ReportDelayRoute', { auth: 'service', postgresOnly: true, query: 'dispatch' }],
  ['POST', '/notifications/report-delays/{eventId}/callback', 'createReportDelayCallback', 'CallbackCase', { auth: 'service', postgresOnly: true }],
  ['POST', '/notifications/deliveries', 'recordNotificationDelivery', 'DeliveryReceipt', { auth: 'service', input: 'DeliveryReceiptInput' }],
  ['POST', '/notifications/whatsapp/status', 'recordMetaWhatsAppStatus', 'WebhookAccepted', { auth: 'service', input: 'MetaDeliveryStatus' }],
];

export function makeOpenApi() {
  const paths = {};
  const json = (schema) => ({ 'application/json': { schema } });
  for (const [method, path, operationId, output, options] of operations) {
    const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) =>
      ({ name, in: 'path', required: true, schema: name === 'patientId' ? id : string }));
    if (options.query) parameters.push({ name: options.query, in: 'query', schema: string });
    if (options.voiceOnly) parameters.push({ name: 'X-Swagat-Voice-Call', in: 'header', required: true, schema: string });
    if (options.key) parameters.push({ name: 'Idempotency-Key', in: 'header', required: true, schema: { ...string, maxLength: 200 } });
    const responses = { [options.success ?? 200]: {
      description: 'Success', content: json(options.array ? list(output) : ref(output)),
    } };
    for (const [code, description] of Object.entries({
      400: 'Invalid input', 401: 'Authentication required', 403: 'Action forbidden',
      404: 'Record unavailable', 409: 'Conflict', 429: 'Too many attempts', 500: 'Internal server error',
    })) responses[code] = { description, content: json(ref('Error')) };
    if (options.postgresOnly) responses[503] = { description: 'PostgreSQL required', content: json(ref('Error')) };
    (paths[path] ??= {})[method.toLowerCase()] = {
      operationId, parameters, responses,
      ...(options.auth ? { security: [{ Bearer: [] }], 'x-actor': options.auth } : {}),
      ...(options.input ? { requestBody: { required: true, content: json(ref(options.input)) } } : {}),
      ...(options.mockOnly ? { 'x-mock-only': true } : {}),
      ...(options.postgresOnly ? { 'x-postgres-only': true } : {}),
    };
  }
  return {
    openapi: '3.1.0', info: { title: 'Swagat 1.0', version: '0.1.0' },
    servers: [{ url: 'http://127.0.0.1:4100/v1' }], paths,
    components: { schemas, securitySchemes: { Bearer: { type: 'http', scheme: 'bearer' } } },
  };
}

export function validateInput(name, body) {
  const schema = schemas[name];
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Expected a JSON object.';
  for (const key of Object.keys(body)) if (!(Object.hasOwn(schema.properties, key))) return 'Unexpected field: ' + key;
  for (const key of schema.required) if (!Object.hasOwn(body, key)) return 'Missing field: ' + key;
  for (const [key, value] of Object.entries(body)) {
    const field = schema.properties[key];
    if (Object.hasOwn(field, 'const') && value !== field.const) return 'Invalid value: ' + key;
    if (field.type === 'string' && (typeof value !== 'string' || !value.trim())) return 'Invalid value: ' + key;
    if (field.type === 'boolean' && typeof value !== 'boolean') return 'Invalid value: ' + key;
    if (field.maxLength && typeof value === 'string' && value.length > field.maxLength) return 'Invalid value: ' + key;
    if (field.pattern && !new RegExp(field.pattern).test(value)) return 'Invalid format: ' + key;
    if (field.enum && !field.enum.includes(value)) return 'Invalid value: ' + key;
    if (field.format === 'date-time' && (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.test(value) || !Number.isFinite(Date.parse(value)) || !Number.isFinite(Date.parse(value.slice(0, 10) + 'T00:00:00Z')) || new Date(value.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) !== value.slice(0, 10))) {
      return 'Invalid timestamp: ' + key;
    }
    if (field.format === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) {
      return 'Invalid date: ' + key;
    }
  }
  return null;
}
