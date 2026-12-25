import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { makeOpenApi, operations, validateInput } from '../../packages/contracts/index.mjs';
import { publicSlot } from './hospital/slot-eligibility.mjs';
import { createRollingConsultationSlots, localDate, rollingSlotEligibility } from './hospital/rolling-slots.mjs';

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

export function createMockApi({ scheduling, mode = 'mock', clock = () => Date.now(), rollingDates = false } = {}) {
  const { patients, staff, departments, doctors, slots: sourceSlots } = structuredClone(fixture);
  let slots = sourceSlots;
  let slotDate;
  const reservedSlots = new Map();
  function currentSlots(now) {
    if (rollingDates && localDate(now) !== slotDate) {
      slotDate = localDate(now);
      slots = createRollingConsultationSlots(sourceSlots, now);
    }
    return slots;
  }
  const patientRecords = new Map(patients.map(patient => [patient.patientId, patient]));
  const appointments = new Map((rollingDates ? [] : fixture.scenarios.flatMap(s => s.appointments)).map(
    ({ appointmentId, patientId, slotId, status }) => [appointmentId, { appointmentId, patientId, slotId, status }],
  ));
  const sessions = new Map();
  const cases = new Map();
  const caseDepartments = new Map();
  const requests = new Map();
  const receipts = new Map();
  const notificationClaims = new Map();
  const events = [];
  let nextPatient = 100001 + patients.length;

  async function authenticate(request, role) {
    if (!role) return null;
    const match = request.headers.authorization?.match(/^Bearer (.+)$/);
    if (!match) reject(401, 'AUTH_REQUIRED', 'Bearer token required.');
    const token = match[1];
    if (scheduling?.authenticate) return scheduling.authenticate(token, role);
    const assigned = staff.find(member => member.token === token);
    if (role === 'patient' && sessions.get(token)?.expiresAt > Date.now()) return { id: sessions.get(token).patientId, role };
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
  function reserved(slotId) {
    return [...appointments.values()].some(item => item.slotId === slotId && item.status !== 'CANCELLED');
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
    if (existing?.status === 'CANCELLED') reject(409, 'APPOINTMENT_CANCELLED', 'A cancelled appointment cannot be rescheduled. Book a new appointment.');
    const now = clock();
    const slot = currentSlots(now).find(item => item.slotId === body.slotId);
    if (!slot || rollingSlotEligibility(slot, now) !== 'available' || (reserved(slot.slotId) && existing?.slotId !== slot.slotId)) {
      reject(409, 'SLOT_UNAVAILABLE', 'Choose another slot.');
    }
    const result = {
      appointmentId: existing?.appointmentId ?? randomUUID(),
      patientId: actor.id, slotId: body.slotId, status: existing?.status ?? 'CONFIRMED',
    };
    appointments.set(result.appointmentId, result);
    if (rollingDates) reservedSlots.set(slot.slotId, slot);
    requests.set(scope, { slotId: body.slotId, result });
    if (existing?.slotId !== body.slotId) events.push({
      eventId: randomUUID(), type: reschedule ? 'appointment.rescheduled' : 'appointment.confirmed',
      appointmentId: result.appointmentId, patientId: actor.id, occurredAt: new Date().toISOString(),
    });
    return result;
  }

  function appointmentNotificationRoute(eventId) {
    const event = events.find(item => item.eventId === eventId && item.type.startsWith('appointment.'));
    if (!event) reject(404, 'NOT_FOUND', 'Record unavailable.');
    const appointment = appointments.get(event.appointmentId);
    const latest = events.findLast(item => item.appointmentId === event.appointmentId && item.type.startsWith('appointment.'));
    const patient = patientRecords.get(event.patientId);
    let reason = null;
    if (['SENT', 'DELIVERED'].includes(receipts.get(eventId)?.status)) reason = 'ALREADY_HANDLED';
    else if (latest.eventId !== eventId || !appointment || (event.type === 'appointment.cancelled' ? appointment.status !== 'CANCELLED' : appointment.status !== 'CONFIRMED')) reason = 'STALE';
    else if (!patient?.whatsappOptIn) reason = 'NO_WHATSAPP_OPT_IN';
    return { channel: reason ? 'NONE' : 'WHATSAPP', recipient: reason ? null : patient.mobile, reason };
  }
  const handlers = {
    registerPatient({ body }) {
      if ([...patientRecords.values()].some(patient => patient.mobile === body.mobile &&
        patient.dateOfBirth === body.dateOfBirth)) reject(409, 'POSSIBLE_DUPLICATE', 'Use returning-patient or staff support.');
      const patientId = String(nextPatient++);
      patientRecords.set(patientId, { ...body, patientId, whatsappOptIn: false });
      return { patientId, name: body.name };
    },
    signInPatient({ body }) {
      if (!patientRecords.has(body.patientId)) reject(404, 'PATIENT_UNAVAILABLE', 'Patient ID unavailable.');
      const accessToken = randomUUID();
      sessions.set(accessToken, { patientId: body.patientId, expiresAt: Date.now() + 3600000 });
      return { accessToken, patientId: body.patientId };
    },
    listDepartments: () => departments.map(({ departmentId, name }) => ({ departmentId, name })),
    listDoctors: ({ url }) => doctors.filter(doctor =>
      !url.searchParams.has('departmentId') || doctor.departmentId === url.searchParams.get('departmentId')).map(({ doctorId, departmentId, name }) => ({ doctorId, departmentId, name })),
    listSlots({ url }) {
      const now = clock();
      return currentSlots(now).filter(slot => rollingSlotEligibility(slot, now) === 'available' && !reserved(slot.slotId) &&
        (!url.searchParams.has('doctorId') || slot.doctorId === url.searchParams.get('doctorId'))).map(publicSlot);
    },
    listAppointments({ actor }) {
      return [...appointments.values()].filter(item => item.patientId === actor.id).map(item => ({ ...item,
        slot: reservedSlots.get(item.slotId) ?? sourceSlots.find(slot => slot.slotId === item.slotId), kind: 'CONSULTATION', diagnosticOrderId: null }));
    },
    cancelAppointment({ request, actor, params, body }) {
      const key = request.headers['idempotency-key'];
      if (typeof key !== 'string' || !key.trim() || key.length > 200) reject(400, 'REQUEST_KEY_REQUIRED', 'Supply an Idempotency-Key.');
      const scope = JSON.stringify([actor.id, 'cancelAppointment', params.appointmentId, key]);
      const fingerprint = JSON.stringify({ reason: body.reason ?? null, ...(body.expectedSlotId ? { expectedSlotId: body.expectedSlotId } : {}) });
      const previous = requests.get(scope);
      if (previous) {
        if (previous.slotId !== fingerprint) reject(409, 'REQUEST_KEY_REUSED', 'Use a fresh key for different cancellation details.');
        return previous.result;
      }
      const appointment = ownAppointment(params.appointmentId, actor);
      if (body.expectedSlotId && body.expectedSlotId !== appointment.slotId) reject(409, 'APPOINTMENT_CHANGED', 'Refresh the appointment and confirm cancellation again.');
      const result = { ...appointment, status: 'CANCELLED' };
      if (appointment.status !== 'CANCELLED') {
        const slot = reservedSlots.get(appointment.slotId) ?? sourceSlots.find(item => item.slotId === appointment.slotId);
        if (!slot || Date.parse(slot.startsAt) <= clock()) reject(409, 'APPOINTMENT_STARTED', 'Contact hospital staff to cancel this appointment.');
        appointments.set(result.appointmentId, result);
        events.push({ eventId: randomUUID(), type: 'appointment.cancelled', appointmentId: result.appointmentId, patientId: actor.id, occurredAt: new Date().toISOString() });
      }
      requests.set(scope, { slotId: fingerprint, result });
      return result;
    },
    bookAppointment: saveAppointment,
    getAppointment: ({ params, actor }) => ownAppointment(params.appointmentId, actor),
    rescheduleAppointment: saveAppointment,
    createEscalation({ body }) {
      const { departmentId, ...details } = body;
      if (departmentId && !departments.some(d => d.departmentId === departmentId)) reject(400, 'INVALID_DEPARTMENT', 'Choose a hospital department.');
      const item = { ...details, caseId: randomUUID(), status: 'OPEN', assigneeId: null };
      cases.set(item.caseId, item);
      if (departmentId) caseDepartments.set(item.caseId, departmentId);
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
      if (!staff.some(member => member.staffId === body.assigneeId && member.role === 'triage' && member.active !== false && (!caseDepartments.has(item.caseId) || member.coverageDepartmentIds?.includes(caseDepartments.get(item.caseId))))) {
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
    getAppointmentNotificationRoute({ params }) { return appointmentNotificationRoute(params.eventId); },
    claimAppointmentNotification({ params }) {
      const route = appointmentNotificationRoute(params.eventId);
      if (route.channel === 'NONE') return route;
      if ((notificationClaims.get(params.eventId) ?? 0) > Date.now()) return { channel: 'NONE', recipient: null, reason: 'IN_PROGRESS' };
      notificationClaims.set(params.eventId, Date.now() + 300000);
      return route;
    },
    getNotificationConsent: ({ params }) => ({
      whatsappOptIn: find(patientRecords, params.patientId).whatsappOptIn,
    }),
    getNotificationRecipient({ params }) {
      const patient = find(patientRecords, params.patientId);
      return { recipient: patient.whatsappOptIn ? patient.mobile : null };
    },
    updateNotificationConsent({ params, actor, body }) {
      if (actor.id !== params.patientId) reject(404, 'NOT_FOUND', 'Record unavailable.');
      const patient = find(patientRecords, actor.id);
      patient.whatsappOptIn = body.whatsappOptIn;
      return { whatsappOptIn: patient.whatsappOptIn };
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
      const portalOrigins = [`http://127.0.0.1:${Number(process.env.WEB_PORT ?? 4173)}`, `http://localhost:${Number(process.env.WEB_PORT ?? 4173)}`];
      if (portalOrigins.includes(request.headers.origin)) {
        response.setHeader('Access-Control-Allow-Origin', request.headers.origin);
        response.setHeader('Vary', 'Origin');
        if (request.method === 'OPTIONS') {
          response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
          response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
          return response.writeHead(204).end();
        }
      }

      if (request.method === 'GET' && url.pathname === '/health') return json(response, 200, { mode, ok: true });
      if (request.method === 'GET' && url.pathname === '/openapi.json') return json(response, 200, makeOpenApi());
      for (const { method, operation, options, pattern } of routes) {
        const match = url.pathname.match(pattern);
        if (method !== request.method || !match) continue;
        const actor = await authenticate(request, options.auth);
        const params = match.groups ?? {};
        if (params.patientId && !/^\d+$/.test(params.patientId)) reject(400, 'INVALID_INPUT', 'Patient ID must contain digits only.');
        if (options.query && url.searchParams.has(options.query) && !url.searchParams.get(options.query).trim()) reject(400, 'INVALID_INPUT', 'Query value cannot be empty.');
        const body = options.input ? await bodyFrom(request) : undefined;
        const problem = options.input && validateInput(options.input, body);
        if (problem) reject(400, 'INVALID_INPUT', problem);
        const handler = scheduling?.[operation] ?? handlers[operation];
        if (!handler) reject(503, 'POSTGRES_REQUIRED', 'This workflow requires PostgreSQL mode.');
        const result = await handler({ request, actor, body, operation, url, params });
        return json(response, options.success ?? 200, result);
      }
      return json(response, 404, { code: 'NOT_FOUND', message: 'Route unavailable.' });
    } catch (error) {
      if (!(error instanceof ApiError)) console.error('Unexpected API error', error.code ?? error.name);
      if (!response.destroyed) json(response, error instanceof ApiError ? error.status : 500, {
        code: error instanceof ApiError ? error.code : 'INTERNAL_ERROR', message: error instanceof ApiError ? error.message : 'Unexpected server error.',
      });
    }
  });
}

export async function createPostgresApi({ connectionString = process.env.DATABASE_URL, pool, serviceToken = process.env.SWAGAT_SERVICE_TOKEN || 'mock-service', staff = fixture.staff, clock = () => Date.now() } = {}) {
  const { createPostgresScheduling } = await import('./persistence/postgres-scheduling.mjs');
  const { createPostgresAccess } = await import('./persistence/postgres-access.mjs');
  if (!pool && !connectionString) throw new Error('DATABASE_URL is required');
  const ownedPool = !pool;
  if (!pool) {
    const { Pool } = await import('pg');
    pool = new Pool({ connectionString });
  }
  try {
    const access = createPostgresAccess(pool, { serviceToken, reject });
    const { diagnosticSlots } = await import('./hospital/synthetic-fixtures.mjs');
    const { createSyntheticHospitalAdapter } = await import('./hospital/synthetic-adapter.mjs');
    const { createDiagnosticScheduling } = await import('./hospital/diagnostic-scheduling.mjs');
    const adapter = createSyntheticHospitalAdapter(pool, [...fixture.slots, ...diagnosticSlots], clock);
    const scheduling = await createPostgresScheduling(pool, fixture.slots, fixture.patients, staff, adapter, reject, clock);
    const diagnostics = createDiagnosticScheduling(pool, adapter, diagnosticSlots, reject, clock);
    const { createReportDelayNotifications } = await import('./hospital/report-delay-notifications.mjs');
    const reportDelays = createReportDelayNotifications(pool, reject);
    const { createAppointmentNotifications } = await import('./persistence/appointment-notifications.mjs');
    const appointmentNotifications = createAppointmentNotifications(pool, reject);
    const server = createMockApi({ scheduling: { ...scheduling, ...access, ...diagnostics, ...reportDelays, ...appointmentNotifications }, mode: 'postgres' });
    if (ownedPool) server.once('close', () => pool.end());
    return server;
  } catch (error) {
    if (ownedPool) await pool.end();
    throw error;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.MOCK_API_PORT ?? 4100);
  const server = process.env.DATABASE_URL ? await createPostgresApi() : createMockApi({ rollingDates: process.env.SWAGAT_DEMO_ROLLING_DATES !== '0' });
  server.listen(port, '127.0.0.1', () => console.log('Swagat API on http://127.0.0.1:' + port));
}
