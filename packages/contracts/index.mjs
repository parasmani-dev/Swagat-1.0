const string = { type: 'string', minLength: 1 };
const id = { type: 'string', pattern: '^[0-9]+$' };
const date = { type: 'string', format: 'date' };
const timestamp = { type: 'string', format: 'date-time' };
const boolean = { type: 'boolean' };
const ref = (name) => ({ $ref: '#/components/schemas/' + name });
const list = (name) => ({ type: 'array', items: ref(name) });
const choice = (...values) => ({ type: 'string', enum: values });
const object = (properties, required = Object.keys(properties)) =>
  ({ type: 'object', additionalProperties: false, required, properties });

export const schemas = {
  Registration: object({ name: string, dateOfBirth: date, gender: string, mobile: { type: 'string', pattern: '^\\+[1-9][0-9]{7,14}$' } }),
  Patient: object({ patientId: id, name: string }),
  VerificationStart: object({ patientId: id }),
  Challenge: object({ challengeId: string }),
  Verification: object({ challengeId: string, code: { type: 'string', pattern: '^[0-9]{6}$' } }),
  PatientSession: object({ patientId: id, accessToken: string }),
  Department: object({ departmentId: string, name: string }),
  Doctor: object({ doctorId: string, departmentId: string, name: string }),
  Slot: object({ slotId: string, doctorId: string, startsAt: timestamp, endsAt: timestamp }),
  Booking: object({ slotId: string, confirmedByPatient: { const: true } }),
  Appointment: object({ appointmentId: string, patientId: id, slotId: string,
    status: choice('CONFIRMED', 'PENDING') }),
  EscalationInput: object({
    summary: string, priority: choice('ROUTINE', 'SENSITIVE', 'EMERGENCY'), callId: string,
  }),
  Assignment: object({ assigneeId: string }),
  EscalationTransition: object({ status: choice('ACCEPTED', 'RESOLVED') }),
  Escalation: object({ caseId: string, summary: string, priority: choice('ROUTINE', 'SENSITIVE', 'EMERGENCY'),
    callId: string, status: choice('OPEN', 'ASSIGNED', 'ACCEPTED', 'RESOLVED'), assigneeId: { type: ['string', 'null'] } }),
  NotificationEvent: object({
    eventId: string, type: choice('appointment.confirmed', 'appointment.rescheduled'),
    appointmentId: string, patientId: id, occurredAt: timestamp,
  }),
  DeliveryReceipt: object({ eventId: string, status: choice('SENT', 'DELIVERED', 'FAILED') }),
  Consent: object({ whatsappOptIn: boolean }),
  NotificationRecipient: object({ recipient: { type: ['string', 'null'] } }),
  Error: object({ code: string, message: string }),
};

// Method, path, operation ID, response schema, options.
export const operations = [
  ['POST', '/patients', 'registerPatient', 'Patient', { input: 'Registration', success: 201 }],
  ['POST', '/verification/challenges', 'startVerification', 'Challenge', { input: 'VerificationStart', success: 201 }],
  ['POST', '/verification/confirm', 'verifyPatient', 'PatientSession', { input: 'Verification' }],
  ['GET', '/directory/departments', 'listDepartments', 'Department', { array: true }],
  ['GET', '/directory/doctors', 'listDoctors', 'Doctor', { array: true, query: 'departmentId' }],
  ['GET', '/slots', 'listSlots', 'Slot', { array: true, query: 'doctorId' }],
  ['POST', '/appointments', 'bookAppointment', 'Appointment', { input: 'Booking', auth: 'patient', key: true, success: 201 }],
  ['GET', '/appointments/{appointmentId}', 'getAppointment', 'Appointment', { auth: 'patient' }],
  ['POST', '/appointments/{appointmentId}/reschedule', 'rescheduleAppointment', 'Appointment', { input: 'Booking', auth: 'patient', key: true }],
  ['POST', '/escalations', 'createEscalation', 'Escalation', { input: 'EscalationInput', auth: 'service', success: 201 }],
  ['GET', '/escalations', 'listEscalations', 'Escalation', { auth: 'staff', array: true }],
  ['POST', '/escalations/{caseId}/assign', 'assignEscalation', 'Escalation', { input: 'Assignment', auth: 'supervisor' }],
  ['PATCH', '/escalations/{caseId}', 'updateEscalationStatus', 'Escalation', { input: 'EscalationTransition', auth: 'triage' }],
  ['GET', '/notifications/events', 'listNotificationEvents', 'NotificationEvent', { auth: 'service', array: true, mockOnly: true }],
  ['GET', '/notifications/consent/{patientId}', 'getNotificationConsent', 'Consent', { auth: 'service' }],
  ['GET', '/notifications/recipient/{patientId}', 'getNotificationRecipient', 'NotificationRecipient', { auth: 'service' }],
  ['POST', '/notifications/deliveries', 'recordNotificationDelivery', 'DeliveryReceipt', { auth: 'service', input: 'DeliveryReceipt' }],
];

export function makeOpenApi() {
  const paths = {};
  const json = (schema) => ({ 'application/json': { schema } });
  for (const [method, path, operationId, output, options] of operations) {
    const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) =>
      ({ name, in: 'path', required: true, schema: name === 'patientId' ? id : string }));
    if (options.query) parameters.push({ name: options.query, in: 'query', schema: string });
    if (options.key) parameters.push({ name: 'Idempotency-Key', in: 'header', required: true, schema: string });
    const responses = { [options.success ?? 200]: {
      description: 'Success', content: json(options.array ? list(output) : ref(output)),
    } };
    for (const [code, description] of Object.entries({
      400: 'Invalid input', 401: 'Authentication required', 403: 'Action forbidden',
      404: 'Record unavailable', 409: 'Conflict', 429: 'Too many attempts',
    })) responses[code] = { description, content: json(ref('Error')) };
    (paths[path] ??= {})[method.toLowerCase()] = {
      operationId, parameters, responses,
      ...(options.auth ? { security: [{ Bearer: [] }], 'x-actor': options.auth } : {}),
      ...(options.input ? { requestBody: { required: true, content: json(ref(options.input)) } } : {}),
      ...(options.mockOnly ? { 'x-mock-only': true } : {}),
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
    if (field.pattern && !new RegExp(field.pattern).test(value)) return 'Invalid format: ' + key;
    if (field.enum && !field.enum.includes(value)) return 'Invalid value: ' + key;
    if (field.format === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) {
      return 'Invalid date: ' + key;
    }
  }
  return null;
}
