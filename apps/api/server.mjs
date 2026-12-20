import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { makeOpenApi, operations, validateInput } from '../../packages/contracts/index.mjs';

const fixture = JSON.parse(readFileSync(new URL('../../fixtures/hospital.json', import.meta.url), 'utf8'));
const routes = operations.map(([method, path, operation, optionsSchema, options]) => ({
  method, operation, options, pattern: new RegExp('^/v1' + path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)') + '$'),
}));

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
function reject(status, code, message) { throw new ApiError(status, code, message); }
function find(records, id) {
  if (!records.has(id)) reject(404, 'NOT_FOUND', 'Record unavailable.');
  return records.get(id);
}
function json(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}
async function bodyFrom(request) {
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 8192) reject(400, 'INPUT_TOO_LARGE', 'Request exceeds 8 KB.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { return reject(400, 'INVALID_JSON', 'Send a JSON object.'); }
}

export function createMockApi() {
  const { patients, staff, departments, doctors, slots } = structuredClone(fixture);
  const patientRecords = new Map(patients.map(patient => [patient.patientId, patient]));
  const appointments = new Map();
  const challenges = new Map();
  const sessions = new Map();
  const cases = new Map();
  const requests = new Map();
  const receipts = new Map();
  const events = [];
  let nextPatient = 100003;

  function authenticate(request, role) {
    if (!role) return null;
    const match = request.headers.authorization?.match(/^Bearer (.+)$/);
    if (!match) reject(401, 'AUTH_REQUIRED', 'Bearer token required.');
    const token = match[1];
    const assigned = staff.find(member => member.token === token);
    if (role === 'patient' && sessions.has(token)) return { id: sessions.get(token), role };
    if (role === 'service' && token === 'mock-service') return { id: 'mock-service', role };
    if (assigned && (role === assigned.role || role === 'staff')) {
      return { id: assigned.staffId, role: assigned.role };
    }
    return reject(403, 'FORBIDDEN', 'This token cannot perform the action.');
  }
  function ownAppointment(id, actor) {
    const appointment = appointments.get(id);
    if (!appointment || appointment.patientId !== actor.id) reject(404, 'NOT_FOUND', 'Record unavailable.');
    return appointment;
  }
  function available(slotId) {
    return slots.some(slot => slot.slotId === slotId) &&
      ![...appointments.values()].some(item => item.slotId === slotId);
  }
  function saveAppointment({ request, actor, body, params, operation }) {
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || !key.trim() || key.length > 200) {
      reject(400, 'REQUEST_KEY_REQUIRED', 'Supply an Idempotency-Key header of up to 200 characters.');
    }
    const scope = JSON.stringify([actor.id, operation, params.appointmentId, key]);
    const previous = requests.get(scope);
    if (previous) {
      if (previous.slotId !== body.slotId) reject(409, 'REQUEST_KEY_REUSED', 'Use a fresh key for a different slot.');
      return previous.result;
    }
    const reschedule = operation === 'rescheduleAppointment';
    const existing = reschedule ? ownAppointment(params.appointmentId, actor) : null;
    if (!available(body.slotId) && existing?.slotId !== body.slotId) {
      reject(409, 'SLOT_UNAVAILABLE', 'Choose another slot.');
    }
    const result = {
      appointmentId: existing?.appointmentId ?? randomUUID(),
      patientId: actor.id, slotId: body.slotId, status: 'CONFIRMED',
    };
    appointments.set(result.appointmentId, result);
    requests.set(scope, { slotId: body.slotId, result });
    if (existing?.slotId !== body.slotId) events.push({
      eventId: randomUUID(), type: reschedule ? 'appointment.rescheduled' : 'appointment.confirmed',
      appointmentId: result.appointmentId, patientId: actor.id, occurredAt: new Date().toISOString(),
    });
    return result;
  }

  const handlers = {
    registerPatient({ body }) {
      if ([...patientRecords.values()].some(patient => patient.mobile === body.mobile &&
        patient.dateOfBirth === body.dateOfBirth)) reject(409, 'POSSIBLE_DUPLICATE', 'Use returning-patient or staff support.');
      const patientId = String(nextPatient++);
      patientRecords.set(patientId, { ...body, patientId, whatsappOptIn: false });
      return { patientId, name: body.name };
    },
    startVerification({ body }) {
      const challengeId = randomUUID();
      challenges.set(challengeId, { patientId: body.patientId, attempts: 0, expiresAt: Date.now() + 300_000 });
      return { challengeId };
    },
    verifyPatient({ body }) {
      const challenge = challenges.get(body.challengeId);
      if (!challenge || challenge.expiresAt <= Date.now()) reject(401, 'VERIFICATION_FAILED', 'Start a new challenge.');
      if (challenge.attempts >= 3) reject(429, 'TOO_MANY_ATTEMPTS', 'Start a new challenge.');
      challenge.attempts++;
      if (body.code !== '123456' || !patientRecords.has(challenge.patientId)) {
        reject(401, 'VERIFICATION_FAILED', 'Verification failed.');
      }
      challenges.delete(body.challengeId);
      const accessToken = randomUUID();
      sessions.set(accessToken, challenge.patientId);
      return { accessToken, patientId: challenge.patientId };
    },
    listDepartments: () => departments,
    listDoctors: ({ url }) => doctors.filter(doctor =>
      !url.searchParams.has('departmentId') || doctor.departmentId === url.searchParams.get('departmentId')),
    listSlots: ({ url }) => slots.filter(slot => available(slot.slotId) &&
      (!url.searchParams.has('doctorId') || slot.doctorId === url.searchParams.get('doctorId'))),
    bookAppointment: saveAppointment,
    getAppointment: ({ params, actor }) => ownAppointment(params.appointmentId, actor),
    rescheduleAppointment: saveAppointment,
    createEscalation({ body }) {
      const item = { ...body, caseId: randomUUID(), status: 'OPEN', assigneeId: null };
      cases.set(item.caseId, item);
      return item;
    },
    listEscalations({ actor }) {
      if (actor.role === 'supervisor') return [...cases.values()];
      if (actor.role === 'triage') return [...cases.values()].filter(item => item.assigneeId === actor.id);
      return reject(403, 'FORBIDDEN', 'This role cannot view triage cases.');
    },
    assignEscalation({ params, body }) {
      const item = find(cases, params.caseId);
      if (item.status !== 'OPEN') reject(409, 'CASE_STATE_CONFLICT', 'Assign an open case.');
      if (!staff.some(member => member.staffId === body.assigneeId && member.role === 'triage')) {
        reject(400, 'INVALID_ASSIGNEE', 'Choose a triage nurse.');
      }
      item.assigneeId = body.assigneeId;
      item.status = 'ASSIGNED';
      return item;
    },
    updateEscalationStatus({ params, actor, body }) {
      const item = find(cases, params.caseId);
      if (item.assigneeId !== actor.id) reject(404, 'NOT_FOUND', 'Record unavailable.');
      const next = { ASSIGNED: 'ACCEPTED', ACCEPTED: 'RESOLVED' }[item.status];
      if (body.status !== next) reject(409, 'CASE_STATE_CONFLICT', 'Invalid case transition.');
      item.status = body.status;
      return item;
    },
    listNotificationEvents: () => events,
    getNotificationConsent: ({ params }) => ({
      whatsappOptIn: find(patientRecords, params.patientId).whatsappOptIn,
    }),
    getNotificationRecipient: ({ params }) => {
      const patient = find(patientRecords, params.patientId);
      return { recipient: patient.whatsappOptIn ? patient.mobile : null };
    },
    recordNotificationDelivery({ body }) {
      if (!events.some(event => event.eventId === body.eventId)) reject(404, 'NOT_FOUND', 'Event unavailable.');
      if (receipts.get(body.eventId)?.status === 'DELIVERED') return receipts.get(body.eventId);
      receipts.set(body.eventId, body);
      return body;
    },
  };

  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (request.method === 'GET' && url.pathname === '/health') return json(response, 200, { mode: 'mock', ok: true });
      if (request.method === 'GET' && url.pathname === '/openapi.json') return json(response, 200, makeOpenApi());
      for (const { method, operation, options, pattern } of routes) {
        const match = url.pathname.match(pattern);
        if (method !== request.method || !match) continue;
        const actor = authenticate(request, options.auth);
        const body = options.input ? await bodyFrom(request) : undefined;
        const problem = options.input && validateInput(options.input, body);
        if (problem) reject(400, 'INVALID_INPUT', problem);
        const result = handlers[operation]({ request, actor, body, operation, url, params: match.groups ?? {} });
        return json(response, options.success ?? 200, result);
      }
      return json(response, 404, { code: 'NOT_FOUND', message: 'Route unavailable.' });
    } catch (error) {
      if (!(error instanceof ApiError)) console.error(error);
      if (!response.destroyed) json(response, error.status ?? 500, {
        code: error.code ?? 'INTERNAL_ERROR', message: error.status ? error.message : 'Unexpected server error.',
      });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.MOCK_API_PORT ?? 4100);
  createMockApi().listen(port, '127.0.0.1', () => console.log('Mock API on http://127.0.0.1:' + port));
}
