import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { activeFixture as fixture } from './hospital/active-fixture.mjs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { makeOpenApi, operations, validateInput } from '../../packages/contracts/index.mjs';
import { slotEligibility, publicSlot } from './hospital/slot-eligibility.mjs';

const deriveScrypt = promisify(scrypt);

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
async function bodyFrom(request,limit=8192) {
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) reject(400, 'INPUT_TOO_LARGE', 'Request exceeds the allowed size.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { return reject(400, 'INVALID_JSON', 'Send a JSON object.'); }
}

export function createMockApi({ scheduling, mode = 'mock', clock = () => Date.now(), seedAppointments = true, demoCallerSessions = false, patientPin = false,
  serviceToken = process.env.SWAGAT_SERVICE_TOKEN || 'mock-service',
  receptionPinToken = process.env.SWAGAT_PIN_RECEPTION_TOKEN,
  pinAttempts = Number(process.env.SWAGAT_PIN_ATTEMPTS ?? 5),
  pinCooldownSeconds = Number(process.env.SWAGAT_PIN_COOLDOWN_SECONDS ?? 600),
  voiceCallSeconds = Number(process.env.SWAGAT_VOICE_CALL_SECONDS ?? 900) } = {}) {
  if (patientPin && (demoCallerSessions || (mode !== "mock" && !scheduling?.pin))) throw new Error("Invalid PIN configuration.");
  const { patients, staff, departments, doctors, slots } = structuredClone(fixture);
  const patientRecords = new Map(patients.map(patient => [patient.patientId, patient]));
  const initialAppointments = seedAppointments ? fixture.scenarios.flatMap(s => s.appointments) : [];
  const appointments = new Map(initialAppointments.map(
    ({ appointmentId, patientId, slotId, status }) => [appointmentId, { appointmentId, patientId, slotId, status }],
  ));
  const challenges = new Map();
  const sessions = new Map();
  const enrollmentGrants = new Map();
  const voicePins = new Map();
  const pinEnrollmentAudit = new Map();
  let pinIdentityFailures = [];
  const voicePinFailures = new Map();
  const voiceCalls = new Map();
  const voiceTokens = new Map();
  const voiceMemory = new Map();
  const cases = new Map();
  const requests = new Map();
  const receipts = new Map();
  const notificationClaims = new Map();
  const events = [];
  let nextPatient = Math.max(100000,...patients.map(p=>Number(p.patientId)))+1;

  async function authenticate(request, role) {
    if (!role) return null;
    const match = request.headers.authorization?.match(/^Bearer (.+)$/);
    if (!match) reject(401, 'AUTH_REQUIRED', 'Bearer token required.');
    const token = match[1];
    if (scheduling?.authenticate) return scheduling.authenticate(token, role, request.headers['x-swagat-voice-call']);
    const assigned = staff.find(member => member.token === token);
    if (role === 'patient' && sessions.has(token)) {
      const callId = voiceTokens.get(token);
      if (callId) {
        const call = voiceCalls.get(callId);
        if (!call || call.expiresAt <= clock() || request.headers['x-swagat-voice-call'] !== callId) {
          reject(403, 'FORBIDDEN', 'This patient session is not valid for this call.');
        }
      }
      return { id: sessions.get(token), role, voiceCall: callId };
    }
    if (role === 'service' && token === serviceToken) return { id: 'service', role };
    if (role === 'pin-reception' && receptionPinToken && token === receptionPinToken && token !== serviceToken) {
      return { id: 'reception', role };
    }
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
    return slots.some(slot => slot.slotId === slotId && slotEligibility(slot, clock()) === 'available') &&
      ![...appointments.values()].some(item => item.slotId === slotId && item.status !== 'CANCELLED');
  }
  function saveAppointment({ request, actor, body, params, operation }) {
    if (slots.some(slot => slot.slotId === body.slotId && slot.departmentId === 'emergency-doctors')) {
      reject(409, 'SLOT_UNAVAILABLE', 'Emergency duty shifts cannot be booked.');
    }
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
    if (!slots.some(slot => slot.slotId === body.slotId && slotEligibility(slot, clock()) === 'available') || (!available(body.slotId) && existing?.slotId !== body.slotId)) {
      reject(409, 'SLOT_UNAVAILABLE', 'Choose another slot.');
    }
    const result = {
      appointmentId: existing?.appointmentId ?? randomUUID(),
      patientId: actor.id, slotId: body.slotId, status: existing?.status ?? 'CONFIRMED',
    };
    appointments.set(result.appointmentId, result);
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
  function requireVoicePinConfiguration() {
    if (!serviceToken || serviceToken === 'mock-service' || !receptionPinToken || receptionPinToken === serviceToken) {
      reject(503, 'VOICE_DISABLED', 'Voice PIN testing needs distinct service and reception credentials.');
    }
    if (!Number.isInteger(pinAttempts) || pinAttempts < 1 || pinAttempts > 10 ||
        !Number.isInteger(pinCooldownSeconds) || pinCooldownSeconds < 60 || pinCooldownSeconds > 86400 ||
        !Number.isInteger(voiceCallSeconds) || voiceCallSeconds < 60 || voiceCallSeconds > 3600) {
      reject(503, 'VOICE_DISABLED', 'Voice PIN settings are invalid.');
    }
  }
  const handlers = {
    readVoiceMemory({actor}) {
      const saved = voiceMemory.get(actor.id);
      return saved?.expires > clock() ? saved.summary : {};
    },
    saveVoiceMemory({actor, body}) {
      const {bookedSlot, reviewSlot} = handlers.readVoiceMemory({actor});
      const summary = body.bookedSlot ? body : {...body, bookedSlot, reviewSlot};
      voiceMemory.set(actor.id, {summary, expires: clock() + 30 * 86400000});
      return {ok: true};
    },
    verifyPinEnrollmentIdentity({ actor, body }) {
      requireVoicePinConfiguration();
      const now = clock();
      pinIdentityFailures = pinIdentityFailures.filter(time => time > now - 600_000);
      if (pinIdentityFailures.length >= 10) reject(429, 'PIN_ENROLLMENT_COOLDOWN', 'Try again later.');
      const patient = patientRecords.get(body.patientId);
      const verified = patient?.dateOfBirth === body.dateOfBirth;
      const verificationId = randomUUID();
      pinEnrollmentAudit.set(verificationId, { patientId: patient?.patientId, actorId: actor.id,
        identityCheck: body.identityCheck, verified, checkedAt: now });
      if (!verified) {
        pinIdentityFailures.push(now);
        reject(403, 'IDENTITY_CHECK_FAILED', 'Patient identity could not be verified.');
      }
      return { verificationId };
    },
    async setVoicePin({ actor, body }) {
      requireVoicePinConfiguration();
      const salt = randomBytes(16).toString('hex');
      const verifier = await deriveScrypt(body.pin, salt, 64);
      const grant = pinEnrollmentAudit.get(body.verificationId);
      if (!grant?.verified || grant.patientId !== body.patientId || grant.actorId !== actor.id ||
          grant.action || grant.checkedAt <= clock() - 300_000) {
        reject(403, 'ENROLLMENT_VERIFICATION_REQUIRED', 'Complete a fresh reception identity check.');
      }
      grant.action = voicePins.has(body.patientId) ? 'RESET' : 'ENROLLED';
      grant.completedAt = clock();
      resetPin(body.patientId);
      voicePins.set(body.patientId, { salt, verifier });
      return { ok: true };
    },
    openVoiceCall() {
      requireVoicePinConfiguration();
      const callId = randomUUID();
      voiceCalls.set(callId, { patientId: null, expiresAt: clock() + voiceCallSeconds * 1000 });
      return { callId };
    },
    closeVoiceCall({ body }) {
      requireVoicePinConfiguration();
      closeVoiceCall(body.callId);
      return { ok: true };
    },
    async verifyVoicePin({ body, portal = false, enroll = false }) {
      if (!portal) requireVoicePinConfiguration();
      const call = portal ? { expiresAt: Infinity } : voiceCalls.get(body.callId);
      if (!call || call.expiresAt <= clock() || call.patientId) reject(401, 'PIN_VERIFICATION_FAILED', 'Private PIN verification failed.');
      if (call.verifying) reject(409, 'CALL_VERIFY_IN_PROGRESS', 'This call is already verifying a PIN.');
      call.verifying = true;
      try {
        if (enroll) {
          const grant = enrollmentGrants.get(body.patientId);
          if (!grant || grant.until < Date.now() || grant.mobile !== body.mobile) {
            reject(403, 'ENROLLMENT_UNAVAILABLE', 'Contact reception.');
          }
          const salt = randomBytes(16).toString('hex');
          const verifier = await deriveScrypt(body.pin, salt, 64);
          if (enrollmentGrants.get(body.patientId) !== grant || grant.until < Date.now() ||
              (!portal && voiceCalls.get(body.callId) !== call)) reject(409, 'EXPIRED', 'Contact reception.');
          resetPin(body.patientId);
          voicePins.set(body.patientId, { salt, verifier });
        }
        const initialFailure = voicePinFailures.get(body.patientId);
        if (initialFailure?.lockedUntil > clock()) reject(429, 'PIN_COOLDOWN', 'Try again later.');
        const pin = voicePins.get(body.patientId);
        const salt = pin?.salt ?? '00000000000000000000000000000000';
        const verifier = await deriveScrypt(body.pin, salt, 64);
        if ((!portal && voiceCalls.get(body.callId) !== call) || call.expiresAt <= clock() || call.patientId) {
          reject(401, 'PIN_VERIFICATION_FAILED', 'Private PIN verification failed.');
        }
        const latestFailure = voicePinFailures.get(body.patientId);
        if (latestFailure?.lockedUntil > clock()) reject(429, 'PIN_COOLDOWN', 'Try again later.');
        if (!pin || voicePins.get(body.patientId) !== pin || !timingSafeEqual(verifier, pin.verifier)) {
          const failures = (latestFailure?.failures ?? 0) + 1;
          voicePinFailures.set(body.patientId, { failures,
            lockedUntil: failures >= pinAttempts ? clock() + pinCooldownSeconds * 1000 : 0 });
          reject(401, 'PIN_VERIFICATION_FAILED', 'Private PIN verification failed.');
        }
        voicePinFailures.delete(body.patientId);
        const accessToken = randomBytes(32).toString('base64url');
        call.patientId = body.patientId;
        sessions.set(accessToken, body.patientId);
        if (!portal) voiceTokens.set(accessToken, body.callId);
        return { accessToken, patientId: body.patientId };
      } finally {
        call.verifying = false;
      }
    },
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
    getEmergencyDirectory() {
      const emergency = fixture.directory?.find(record => record.department_slug === 'emergency-doctors');
      if (!emergency) {
        const legacy = fixture.emergencyDepartment;
        if (!legacy) reject(404, 'NOT_FOUND', 'Emergency directory unavailable.');
        return { location: legacy.location, operatingHours: legacy.operatingHours, onDuty: [] };
      }
      const now = clock();
      const ids = new Set(fixture.doctorSessions.filter(session => session.departmentId === 'emergency-doctors' &&
        Date.parse(session.startsAt) <= now && now < Date.parse(session.endsAt)).map(session => session.doctorId));
      return {
        location: emergency.name + ', ' + emergency.floor_label + ', ' + emergency.zone_wing,
        operatingHours: '24/7',
        onDuty: fixture.doctors.filter(doctor => ids.has(doctor.doctorId)).map(doctor => doctor.name),
      };
    },
    listLocations: () => (fixture.directory ?? []).map(row => ({
      departmentId: row.department_slug, name: row.name, floor: row.floor_label, wing: row.zone_wing,
    })),
    listDepartments: () => departments.filter(department => department.active).map(({ departmentId, name, location }) => ({
      departmentId, name, location,
      services: fixture.services.filter(service => service.active && service.departmentId === departmentId)
        .map(({ serviceId, name, kind, durationMinutes }) => ({ serviceId, name, kind, durationMinutes })),
    })),
    listDoctors: ({ url }) => doctors.filter(doctor => doctor.active &&
      (!url.searchParams.has('departmentId') || doctor.departmentId === url.searchParams.get('departmentId')))
      .map(({ doctorId, departmentId, name, designation, serviceIds }) => ({ doctorId, departmentId, name, designation, serviceIds })),
    listSlots: ({ url }) => slots.filter(slot => available(slot.slotId) &&
      (!url.searchParams.has('doctorId') || slot.doctorId === url.searchParams.get('doctorId'))).map(publicSlot),
    listAppointments({ actor }) {
      return [...appointments.values()].filter(item => item.patientId === actor.id).map(item => ({ ...item,
        slot: slots.find(slot => slot.slotId === item.slotId), kind: 'CONSULTATION', diagnosticOrderId: null }));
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
        const slot = slots.find(item => item.slotId === appointment.slotId);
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
      const item = { ...details, ...(departmentId && { departmentId }), caseId: randomUUID(), status: 'OPEN', assigneeId: null };
      if (item.browserStartedAt) item.requestedAt = new Date(clock()).toISOString();
      cases.set(item.caseId, item);
      return item;
    },
    endBrowserHandoff({ body }) {
      for (const item of cases.values()) {
        if (item.callId === body.callId && item.browserStartedAt && !item.browserEndedAt) {
          item.browserEndedAt = new Date(clock()).toISOString();
        }
      }
      return {ok: true};
    },
    cancelBrowserHandoff({ body }) {
      const message = 'Staff assistance withdrawn by the browser caller.';
      let cancelled = false;
      for (const item of cases.values()) {
        if (item.callId !== body.callId || !item.browserStartedAt) continue;
        if (item.status === 'RESOLVED' && item.summary === message) cancelled = true;
        if (item.status !== 'OPEN') continue;
        Object.assign(item, { status: 'RESOLVED', summary: message, resolvedAt: new Date(clock()).toISOString() });
        cancelled = true;
      }
      if (!cancelled) reject(409, 'CASE_STATE_CONFLICT', 'No open browser staff request to cancel.');
      return {ok: true};
    },
    listEscalations({ actor }) {
      if (actor.role === 'supervisor') return [...cases.values()];
      if (actor.role === 'triage') return [...cases.values()].filter(item => item.assigneeId === actor.id);
      return reject(403, 'FORBIDDEN', 'This role cannot view triage cases.');
    },
    getVoiceEscalation({ params }) {
      const record = cases.get(params.caseId);
      if (!record) reject(404, 'NOT_FOUND', 'Case unavailable.');
      return record;
    },
    assignEscalation({ params, body }) {
      const item = find(cases, params.caseId);
      if (item.status !== 'OPEN') reject(409, 'CASE_STATE_CONFLICT', 'Assign an open case.');
      if (!staff.some(member => member.staffId === body.assigneeId && member.role === 'triage' && member.active !== false && (!item.departmentId || member.coverageDepartmentIds?.includes(item.departmentId)))) {
        reject(400, 'INVALID_ASSIGNEE', 'Choose a triage nurse.');
      }
      item.assigneeId = body.assigneeId;
      item.status = 'ASSIGNED';
      if (item.browserStartedAt) item.assignedAt = new Date(clock()).toISOString();
      return item;
    },
    updateEscalationStatus({ params, actor, body }) {
      const item = find(cases, params.caseId);
      if (item.assigneeId !== actor.id) reject(404, 'NOT_FOUND', 'Record unavailable.');
      const next = { ASSIGNED: 'ACCEPTED', ACCEPTED: 'RESOLVED' }[item.status];
      if (body.status !== next) reject(409, 'CASE_STATE_CONFLICT', 'Invalid case transition.');
      item.status = body.status;
      if (item.browserStartedAt) {
        item[body.status === 'ACCEPTED' ? 'acceptedAt' : 'resolvedAt'] = new Date(clock()).toISOString();
      }
      return item;
    },
    listNotificationEvents: () => events,
    listPendingNotificationEvents({url}){const kind=url.searchParams.get('kind');if(!['appointments','reports'].includes(kind))reject(400,'INVALID_INPUT','Choose appointments or reports.');return events.filter(event=>(kind==='reports'?event.type==='report.delayed':event.type.startsWith('appointment.')));},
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
      if(body.messageId)reject(503,'POSTGRES_REQUIRED','Meta delivery tracking requires PostgreSQL mode.');
      if (!events.some(event => event.eventId === body.eventId)) reject(404, 'NOT_FOUND', 'Event unavailable.');
      if (receipts.get(body.eventId)?.status === 'DELIVERED') return receipts.get(body.eventId);
      receipts.set(body.eventId, body);
      return body;
    },
  };

  function closeVoiceCall(callId) {
    for (const [token, scopedCallId] of voiceTokens) {
      if (scopedCallId === callId) {
        sessions.delete(token);
        voiceTokens.delete(token);
      }
    }
    voiceCalls.delete(callId);
  }

  function resetPin(patientId) {
    enrollmentGrants.delete(patientId);
    voicePins.delete(patientId);
    voicePinFailures.delete(patientId);
    for (const [callId, call] of voiceCalls) {
      if (call.patientId === patientId) closeVoiceCall(callId);
    }
    for (const [token, owner] of sessions) {
      if (owner === patientId) sessions.delete(token);
    }
  }

  function authorizePinSetup(patientId, mobile) {
    resetPin(patientId);
    enrollmentGrants.set(patientId, { mobile, until: Date.now() + 600000 });
  }

  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const visit = url.pathname.match(/^\/v1\/diagnostic-orders\/([a-zA-Z0-9-]+)\/visit-options$/);
      if (request.method === 'GET' && visit && scheduling?.visitOptions) {
        const actor = await authenticate(request, 'patient');
        return json(response, 200, await scheduling.visitOptions({ actor, params: { orderId: visit[1] },
          appointmentId: url.searchParams.get('appointmentId') }));
      }
      if (patientPin && request.method === 'POST') {
        if (url.pathname === '/internal/reception/recover-id') {
          await authenticate(request, 'supervisor');
          const { mobile, dateOfBirth } = await bodyFrom(request);
          if (typeof mobile !== 'string' || typeof dateOfBirth !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
            reject(400, 'INVALID_INPUT', 'Enter the verified mobile and date of birth.');
          }
          const matches = scheduling?.pin ? await scheduling.pin.lookup(mobile, dateOfBirth)
            : [...patientRecords.values()].filter(patient => patient.mobile === mobile && patient.dateOfBirth === dateOfBirth);
          if (matches.length !== 1) reject(404, 'NOT_FOUND', 'No unique match. Check the information with reception.');
          return json(response, 200, { patientId: matches[0].patientId });
        }
        if (['/internal/reception/register', '/internal/phone/register'].includes(url.pathname)) {
          const byPhone = url.pathname === '/internal/phone/register';
          await authenticate(request, byPhone ? 'service' : 'supervisor');
          const body = await bodyFrom(request);
          const problem = validateInput('Registration', body);
          if (problem || !body.name.trim() || !body.gender.trim() || Date.parse(body.dateOfBirth) > Date.now()) {
            reject(400, 'INVALID_INPUT', problem || 'Check the registration details.');
          }
          if (byPhone && !scheduling?.pin && [...patientRecords.values()].some(p => p.mobile === body.mobile)) {
            reject(409, 'POSSIBLE_DUPLICATE', 'Use returning-patient or staff support.');
          }
          const patient = scheduling?.pin ? await scheduling.pin.register(body, byPhone) : handlers.registerPatient({ body });
          if (!scheduling?.pin) authorizePinSetup(patient.patientId, body.mobile);
          return json(response, 201, byPhone ? { patientId: patient.patientId } : patient);
        }
        if (url.pathname === '/internal/reception/pin-setup') {
          await authenticate(request, 'supervisor');
          const { patientId, mobile } = await bodyFrom(request);
          if (fixture.hospital?.profile === 'care') {
            reject(403, 'IDENTITY_CHECK_REQUIRED', 'Use audited reception identity verification.');
          }
          if (scheduling?.pin) return json(response, 200, await scheduling.pin.setup(patientId, mobile));
          const patient = patientRecords.get(patientId);
          if (!patient || patient.mobile !== mobile) {
            reject(404, 'NOT_FOUND', 'Check the patient ID and verified number on file.');
          }
          authorizePinSetup(patientId, mobile);
          return json(response, 200, { patientId });
        }
        if (url.pathname === '/internal/phone/enroll' || url.pathname === '/v1/verification/pin') {
          const enroll = url.pathname === '/internal/phone/enroll';
          if (enroll) await authenticate(request, 'service');
          const body = await bodyFrom(request);
          if (typeof body.patientId !== 'string' || !/^\d{1,12}$/.test(body.patientId) ||
              typeof body.pin !== 'string' || !/^\d{6}$/.test(body.pin)) {
            reject(400, 'INVALID_INPUT', 'Enter a patient ID and six-digit PIN.');
          }
          const portal = !enroll || !body.callId;
          if (enroll && portal && fixture.hospital?.profile === 'care') {
            reject(400, 'CALL_REQUIRED', 'A private call is required.');
          }
          const verify = scheduling?.verifyVoicePin ?? handlers.verifyVoicePin;
          return json(response, 200, await verify({ body, portal, enroll }));
        }
        if (['/v1/patients', '/v1/verification/challenges', '/v1/verification/confirm'].includes(url.pathname)) {
          reject(403, 'PIN_REQUIRED', 'Use patient PIN sign-in or contact reception.');
        }
      }
      if (demoCallerSessions && mode === 'mock' && request.method === 'POST' && url.pathname === '/internal/demo-caller-session') {
        await authenticate(request, 'service');
        const { patientId } = await bodyFrom(request);
        if (!fixture.patients.some(patient => patient.patientId === patientId)) {
          reject(404, 'NOT_FOUND', 'Unknown demo patient.');
        }
        const accessToken = randomUUID();
        sessions.set(accessToken, patientId);
        return json(response, 200, { accessToken, patientId });
      }
      if (request.method === 'GET' && url.pathname === '/health') {
        return json(response, 200, { mode, ok: true,
          ...(fixture.hospital?.profile && { profile: fixture.hospital.profile }),
          ...(patientPin && { patientPin }) });
      }
      if (request.method === 'GET' && url.pathname === '/openapi.json') return json(response, 200, makeOpenApi());
      for (const { method, operation, options, pattern } of routes) {
        const match = url.pathname.match(pattern);
        if (method !== request.method || !match) continue;
        const actor = await authenticate(request, options.auth);
        if (options.voiceOnly && !actor.voiceCall) reject(403, 'FORBIDDEN', 'Verified voice call required.');
        const params = match.groups ?? {};
        if (params.patientId && !/^\d+$/.test(params.patientId)) reject(400, 'INVALID_INPUT', 'Patient ID must contain digits only.');
        if (options.query && url.searchParams.has(options.query) && !url.searchParams.get(options.query).trim()) reject(400, 'INVALID_INPUT', 'Query value cannot be empty.');
        const body = options.input ? await bodyFrom(request,['validateSchedule','syncSchedule'].includes(operation)?2200000:8192) : undefined;
        const problem = options.input && validateInput(options.input, body);
        if (problem) reject(400, 'INVALID_INPUT', problem);
        if (operation === 'saveVoiceMemory') {
          const doctor = doctors.find(d => d.doctorId === body.doctorId);
          if ((body.doctorId && !doctor) || (body.departmentId && !departments.some(d => d.departmentId === body.departmentId)) ||
              (doctor && body.departmentId && doctor.departmentId !== body.departmentId) ||
              (body.reviewSlot && !body.bookedSlot) || (body.bookedSlot && body.stage !== 'done')) {
            reject(400, 'INVALID_INPUT', 'Invalid booking context.');
          }
          if (body.bookedSlot) {
            const records = await (scheduling?.listAppointments ?? handlers.listAppointments)({actor});
            const confirmed = id => records.find(row => row.slotId === id && row.status === 'CONFIRMED');
            const booked = confirmed(body.bookedSlot);
            const review = confirmed(body.reviewSlot);
            if (!booked || (body.reviewSlot && (!review || booked.kind !== 'SCAN' || review.kind !== 'REVIEW' ||
                !booked.diagnosticOrderId || booked.diagnosticOrderId !== review.diagnosticOrderId))) {
              reject(400, 'INVALID_INPUT', 'Invalid booking context.');
            }
          }
        }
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

export async function createPostgresApi({ connectionString = process.env.DATABASE_URL, pool, verificationProvider, serviceToken = process.env.SWAGAT_SERVICE_TOKEN || 'mock-service', receptionPinToken = process.env.SWAGAT_PIN_RECEPTION_TOKEN, staff = fixture.staff, clock = () => Date.now(), patientPin = false, authenticateSession, canAssignExotel } = {}) {
  const { createPostgresScheduling } = await import('./persistence/postgres-scheduling.mjs');
  const { createPostgresAccess, createDemoVerificationProvider } = await import('./persistence/postgres-access.mjs');
  if (!pool && !connectionString) throw new Error('DATABASE_URL is required');
  const ownedPool = !pool;
  if (!pool) {
    const { Pool } = await import('pg');
    const schema=process.env.SWAGAT_DATABASE_SCHEMA??(fixture.hospital?.profile==='care'?'swagat_care':null);
    if(schema&&!/^[a-z][a-z0-9_]{0,62}$/.test(schema))throw new Error('Invalid SWAGAT_DATABASE_SCHEMA');
    if(schema){const setup=new Pool({connectionString});try{await setup.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);}finally{await setup.end();}}
    pool = new Pool({ connectionString,...(schema?{options:`-c search_path=${schema}`}:{}) });
  }
  try {
    const access = createPostgresAccess(pool, { provider: verificationProvider ?? createDemoVerificationProvider(), serviceToken, receptionPinToken, reject, canAssignExotel });
    const { diagnosticSlots } = await import('./hospital/synthetic-fixtures.mjs');
    const { createSyntheticHospitalAdapter } = await import('./hospital/synthetic-adapter.mjs');
    const { createDiagnosticScheduling } = await import('./hospital/diagnostic-scheduling.mjs');
    const adapter = createSyntheticHospitalAdapter(pool, [...fixture.slots, ...diagnosticSlots], clock);
    const scheduling = await createPostgresScheduling(pool, fixture.slots, fixture.patients, staff, adapter, reject, clock);
    if(authenticateSession){
      const authenticateInternalService=access.authenticate.bind(access);
      access.authenticate=async(token,role)=>{
        // Service routes retain their private token check; browser accounts never
        // grant service access. All patient/staff roles still require an account.
        if(role==='service')return authenticateInternalService(token,role);
        const actor=await authenticateSession(token,role);
        if(!actor)reject(403,'FORBIDDEN','This account cannot perform the action.');
        return actor;
      };
    }
    const diagnostics = createDiagnosticScheduling(pool, adapter, diagnosticSlots, reject, clock, fixture.slots);
    const { createReportDelayNotifications } = await import('./hospital/report-delay-notifications.mjs');
    const reportDelays = createReportDelayNotifications(pool, reject);
    const { createAppointmentNotifications } = await import('./persistence/appointment-notifications.mjs');
    const appointmentNotifications = createAppointmentNotifications(pool, reject);
    const { createMetaDeliveryHandler } = await import('./persistence/meta-whatsapp-delivery.mjs');
    appointmentNotifications.recordMetaWhatsAppStatus = createMetaDeliveryHandler(pool);
    async function listPendingNotificationEvents({ url }) {
      const kind = url.searchParams.get('kind');
      if (kind === 'appointments') return appointmentNotifications.pendingAppointments();
      if (kind === 'reports') return reportDelays.pendingReports();
      reject(400, 'INVALID_INPUT', 'Choose appointments or reports.');
    }
    const {createScheduleAllocations}=await import('./hospital/schedule-allocations.mjs');
    const sheet=createScheduleAllocations(pool,reject);
    const { createPostgresPin } = await import('./persistence/postgres-pin.mjs');
    const pin = patientPin ? createPostgresPin(pool, scheduling, reject) : undefined;
    const server = createMockApi({ scheduling: { ...scheduling, ...access, ...diagnostics, ...reportDelays, ...appointmentNotifications, listPendingNotificationEvents, ...sheet, pin }, mode: 'postgres', patientPin });
    if (ownedPool) server.once('close', () => pool.end());
    return server;
  } catch (error) {
    if (ownedPool) await pool.end();
    throw error;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.MOCK_API_PORT ?? 4100);
  const server = process.env.DATABASE_URL ? await createPostgresApi({ patientPin: process.env.SWAGAT_PATIENT_PIN === '1' })
    : createMockApi({
      seedAppointments: process.env.SWAGAT_EMPTY_DEMO !== '1',
      demoCallerSessions: process.env.SWAGAT_DEMO_CALLERS === '1',
      patientPin: process.env.SWAGAT_PATIENT_PIN === '1',
    });
  server.listen(port, '127.0.0.1', () => console.log('Swagat API on http://127.0.0.1:' + port));
}
