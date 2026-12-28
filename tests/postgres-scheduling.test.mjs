import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createPostgresApi } from '../apps/api/server.mjs';
import { postgresEnvironment } from './support/postgres-environment.mjs';
import { createWebServer } from '../apps/web/server.mjs';

const connectionString = process.env.TEST_DATABASE_URL;

test('patient registration, PIN and booking survive a PostgreSQL API restart', { skip: !connectionString }, async t => {
  const { db } = await postgresEnvironment(t);
  const listen = async server => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  };
  const close = server => new Promise(resolve => server.close(resolve));
  let api = await createPostgresApi({ pool: db, patientPin: true });
  const origin = await listen(api);
  const web = createWebServer({ patientApiOrigin: origin });
  const portal = await listen(web);
  t.after(async () => {
    await close(web);
    if (api.listening) await close(api);
  });
  const post = async (url, body, headers = {}) => {
    const response = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    assert.ok(response.ok, String(response.status));
    return response.json();
  };
  const details = { name: 'Demo Patient', mobile: '+919000000001', dateOfBirth: '1990-01-01', gender: 'female' };
  const registration = origin + '/internal/phone/register';
   const service = { authorization: 'Bearer mock-service' };
   const register = (body, headers = {}) => fetch(registration, {
     method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
   });
   assert.equal((await register(details)).status, 401);
   const attempts = await Promise.all([register(details, service), register(details, service)]);
   assert.deepEqual(attempts.map(result => result.status).sort(), [201, 409]);
   const { patientId } = await attempts.find(result => result.ok).json();
   assert.equal((await register({ ...details, dateOfBirth: '1995-03-15' }, service)).status, 409);
  assert.equal((await fetch(portal + '/staff/recover-id', {method:'POST'})).status, 405);
  const recovered = await post(origin + '/internal/reception/recover-id', { mobile: details.mobile, dateOfBirth: details.dateOfBirth }, {authorization:'Bearer mock-supervisor'});
  assert.deepEqual(recovered, { patientId });
  const pin = '864207';
  const phone = await post(origin + '/internal/phone/enroll', { patientId, pin, mobile: details.mobile },
    { authorization: 'Bearer mock-service' });
  const booking = await post(origin + '/v1/appointments', { slotId: 'slot-1', confirmedByPatient: true },
    { authorization: 'Bearer ' + phone.accessToken, 'idempotency-key': randomUUID() });
  await close(api);
  api = await createPostgresApi({ pool: db, patientPin: true });
  api.listen(Number(new URL(origin).port), '127.0.0.1');
  await once(api, 'listening');
  const { rows: [saved] } = await db.query(`SELECT name, mobile, date_of_birth::text AS "dateOfBirth", gender
    FROM swagat_patients WHERE patient_id = $1`, [patientId]);
  assert.deepEqual(saved, details);
  const session = await post(portal + '/patient-api/verification/pin', { patientId, pin });
  const rows = await fetch(portal + '/patient-api/appointments', {
    headers: { authorization: 'Bearer ' + session.accessToken },
  }).then(response => response.json());
  assert.deepEqual(rows.map(row => row.appointmentId), [booking.appointmentId]);
  assert.equal(rows[0].status, 'CONFIRMED');
});

test('a scan uses the latest suitable slot and preserves the existing consultation', { skip: !connectionString }, async t => {
  const { start } = await postgresEnvironment(t);
  const { request } = await start();
  async function signIn(patientId) {
    const { data } = await request('/verification/challenges', { method: 'POST', body: { patientId } });
    const session = await request('/verification/confirm', { method: 'POST', body: { challengeId: data.challengeId, code: '123456' } });
    return session.data.accessToken;
  }
  const token = await signIn('100001');
  const other = await signIn('100002');
  const path = '/diagnostic-orders/order-scan-1';
  const book = (url, body, key, actor = token) => request(url, { method: 'POST', token: actor, body, key });
  const consultation = (await book('/appointments', { slotId: 'slot-DR009-3', confirmedByPatient: true }, 'doctor')).data;
  const options = path + '/visit-options?appointmentId=' + consultation.appointmentId;
  const early = (await book('/appointments', { slotId: 'slot-1', confirmedByPatient: true }, 'early')).data;
  assert.deepEqual((await request(path + '/visit-options?appointmentId=' + early.appointmentId, { token })).data, []);
  assert.deepEqual((await request(options, { token })).data.map(item => item.scan.slotId), ['scan-1']);
  await book('/appointments/' + early.appointmentId + '/cancel', { confirmedByPatient: true }, 'release');
  assert.equal((await request(options.replace('order-scan-1', 'order-scan-2'), { token: other })).status, 404);
  const { data: choices } = await request(options, { token });
  assert.deepEqual(choices.map(item => item.scan.slotId), ['scan-2', 'scan-1']);
  const choice = choices[0];
  const body = { scanSlotId: choice.scan.slotId, reviewSlotId: choice.review.slotId,
    existingAppointmentId: consultation.appointmentId, expectedReadyAt: choice.expectedReadyAt, confirmedByPatient: true };
  assert.equal((await book('/diagnostic-orders/order-scan-2/book', body, 'wrong-owner', other)).status, 404);
  assert.equal((await book(path + '/book', { ...body, expectedReadyAt: '2030-01-15T11:55:00+05:30' }, 'too-late')).status, 409);
  assert.equal((await book(path + '/book', { ...body, reviewSlotId: 'slot-DR009-4' }, 'stale')).status, 409);
  const result = await book(path + '/book', body, 'link');
  assert.equal(result.status, 201);
  assert.deepEqual(result.data.review, consultation);
  assert.deepEqual(await book(path + '/book', body, 'link'), result);
  const { data: rows } = await request('/appointments', { token });
  assert.equal(rows.filter(row => row.status === 'CONFIRMED').length, 2);
  assert.equal(rows.find(row => row.kind === 'REVIEW').slot.startsAt, '2030-01-15T12:00:00+05:30');
  assert.equal(rows.find(row => row.kind === 'SCAN').slot.startsAt, '2030-01-15T09:00:00+05:30');
  const delayed = await book(path + '/report', { status: 'DELAYED', expectedReadyAt: '2030-01-15T12:30:00+05:30' }, undefined, 'mock-service');
  assert.equal(delayed.data.reviewNeedsReschedule, true);
  assert.deepEqual(delayed.data.review, consultation);
  const replacement = (await request(path + '/visit-options', { token })).data[0];
  assert.equal(replacement.review.doctorId, 'DR009');
  assert.ok(Date.parse(replacement.review.startsAt) >= Date.parse('2030-01-15T12:40:00+05:30'));
});

test('PostgreSQL booking is exclusive across servers and durable on retry', { skip: !connectionString }, async t => {
  const { Pool } = await import('pg');
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pools = [];
  const servers = [];
  t.after(async () => {
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    for (const pool of pools) await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  async function start(verificationProvider) {
    const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
    pools.push(pool);
    const server = await createPostgresApi({ pool, verificationProvider });
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/v1`;
    return async (path, body, token, key, method = body ? 'POST' : 'GET') => {
      const response = await fetch(base + path, { method, headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
      }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, data: await response.json() };
    };
  }
  async function verify(api, patientId) {
    const challenge = await api('/verification/challenges', { patientId });
    const session = await api('/verification/confirm', { challengeId: challenge.data.challengeId, code: '123456' });
    assert.equal(session.status, 200);
    return session.data.accessToken;
  }
  const apis = [await start(), await start()];
  const registration = { name: 'Registered Demo', dateOfBirth: '1995-01-02', gender: 'undisclosed', mobile: '+12025550199' };
  const registered = await apis[0]('/patients', registration);
  assert.equal(registered.status, 201);
  assert.match(registered.data.patientId, /^\d+$/);
  assert.equal((await apis[1]('/patients', registration)).status, 409);
  const newPatientToken = await verify(apis[1], registered.data.patientId);
  assert.deepEqual((await apis[1]('/notifications/consent/' + registered.data.patientId, undefined, 'mock-service')).data, { whatsappOptIn: false });
  const tokens = await Promise.all(apis.map((api, i) => verify(api, String(100001 + i))));
  const recipientPath = '/notifications/recipient/' + registered.data.patientId;
  assert.equal((await apis[1](recipientPath, undefined, newPatientToken)).status, 403);
  assert.deepEqual((await apis[1](recipientPath, undefined, 'mock-service')).data, { recipient: null });
  const consentPath = '/notifications/consent/' + registered.data.patientId;
  assert.equal((await apis[0](consentPath, { whatsappOptIn: true }, tokens[0], undefined, 'PATCH')).status, 404);
  assert.equal((await apis[0](consentPath, { whatsappOptIn: 'true' }, newPatientToken, undefined, 'PATCH')).status, 400);
  assert.equal((await apis[0](consentPath, { whatsappOptIn: true }, 'mock-service', undefined, 'PATCH')).status, 403);
  assert.deepEqual((await apis[0](consentPath, { whatsappOptIn: true }, newPatientToken, undefined, 'PATCH')).data, { whatsappOptIn: true });
  assert.deepEqual((await apis[1](consentPath, undefined, 'mock-service')).data, { whatsappOptIn: true });
  assert.deepEqual((await apis[1](recipientPath, undefined, 'mock-service')).data, { recipient: registration.mobile });
  assert.deepEqual((await apis[1](consentPath, { whatsappOptIn: false }, newPatientToken, undefined, 'PATCH')).data, { whatsappOptIn: false });
  assert.deepEqual((await apis[1](recipientPath, undefined, 'mock-service')).data, { recipient: null });
  const booking = { slotId: 'slot-1', confirmedByPatient: true };
  const results = await Promise.all(apis.map((api, i) => api('/appointments', booking, tokens[i], 'first')));
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  const winner = results.findIndex(result => result.status === 201);
  const loser = 1 - winner;
  assert.equal(results[loser].data.code, 'SLOT_UNAVAILABLE');
  const id = results[winner].data.appointmentId;
  const restarted = await start();
  const token = await verify(restarted, String(100001 + winner));
  assert.deepEqual(await restarted('/appointments', booking, token, 'first'), results[winner]);
  assert.equal((await restarted('/appointments', { ...booking, slotId: 'slot-2' }, token, 'first')).status, 409);
  assert.equal((await apis[loser]('/appointments/' + id, undefined, tokens[loser])).status, 404);
  const events = () => restarted('/notifications/events', undefined, 'mock-service');
  assert.equal((await events()).data.length, 1);
  const reschedule = await restarted(`/appointments/${id}/reschedule`, { ...booking, slotId: 'slot-2' }, token, 'move');
  assert.equal(reschedule.status, 200);
  assert.equal(reschedule.data.appointmentId, id);
  assert.deepEqual((await restarted('/slots?doctorId=DR001')).data.filter(slot => slot.startsAt.startsWith('2030-01-15')).map(slot => slot.slotId), ['slot-1']);
  assert.deepEqual((await events()).data.map(event => event.type), ['appointment.confirmed', 'appointment.rescheduled']);
  const retries = await Promise.all(apis.map(async (api) => {
    const session = await verify(api, String(100001 + loser));
    return api('/appointments', booking, session, 'concurrent-retry');
  }));
  assert.equal(retries[0].status, 201);
  assert.deepEqual(retries[0], retries[1]);
  assert.equal((await events()).data.length, 3);
  await t.test('verification provider, single-use challenges, and shared session access', async () => {
    const calls = [];
    const provider = {
      async start({ mobile, challengeId }) { calls.push({ mobile, challengeId }); return 'provider-' + challengeId; },
      async verify({ mobile, reference, code }) { return mobile === '+12025550199' && reference.startsWith('provider-') && code === '654321'; },
    };
    const first = await start(provider);
    const second = await start(provider);
    const challenge = await first('/verification/challenges', { patientId: registered.data.patientId });
    assert.equal(calls[0].mobile, '+12025550199');
    const input = { challengeId: challenge.data.challengeId, code: '654321' };
    assert.equal((await first('/verification/confirm', { ...input, code: '123456' })).status, 401);
    assert.equal((await restarted('/verification/confirm', { ...input, code: '123456' })).status, 401);
    const confirmations = await Promise.all([first, second].map(api => api('/verification/confirm', input)));
    assert.deepEqual(confirmations.map(item => item.status).sort(), [200, 401]);
    const session = confirmations.find(item => item.status === 200).data;
    assert.equal((await restarted('/diagnostic-orders', undefined, session.accessToken)).status, 200);
    assert.equal((await first('/verification/confirm', input)).status, 401);
    const locked = await first('/verification/challenges', { patientId: registered.data.patientId });
    for (let attempt = 0; attempt < 3; attempt++) assert.equal((await first('/verification/confirm', { challengeId: locked.data.challengeId, code: '111111' })).status, 401);
    assert.equal((await second('/verification/confirm', { challengeId: locked.data.challengeId, code: '654321' })).status, 429);
    const unknown = await first('/verification/challenges', { patientId: '999999' });
    assert.equal(unknown.status, 201);
    assert.equal((await second('/verification/confirm', { challengeId: unknown.data.challengeId, code: '654321' })).status, 401);
    assert.equal(calls.length, 2);
    const broken = await start({ async start() { throw new Error('provider unavailable'); }, async verify() { return true; } });
    const failed = await broken('/verification/challenges', { patientId: registered.data.patientId });
    assert.equal(failed.status, 201);
    assert.equal((await broken('/verification/confirm', { challengeId: failed.data.challengeId, code: '654321' })).status, 401);
    const expiry = await first('/verification/challenges', { patientId: registered.data.patientId });
    assert.equal(expiry.status, 201);
    await admin.query(`UPDATE ${schema}.swagat_verification_challenges SET expires_at = now() - interval '1 second' WHERE challenge_id = $1`, [expiry.data.challengeId]);
    assert.equal((await first('/verification/confirm', { challengeId: expiry.data.challengeId, code: '654321' })).status, 401);
    assert.equal((await first('/verification/challenges', { patientId: registered.data.patientId })).status, 429);
    await admin.query(`UPDATE ${schema}.swagat_sessions SET expires_at = now() - interval '1 second' WHERE patient_id = $1`, [registered.data.patientId]);
    assert.equal((await restarted('/diagnostic-orders', undefined, session.accessToken)).status, 403);
  });
  await t.test('persistent staff permissions and atomic escalation ownership', async () => {
    const created = await apis[0]('/escalations', { summary: 'Synthetic emergency', priority: 'EMERGENCY', callId: 'test-call' }, 'mock-service');
    assert.equal(created.status, 201);
    const casePath = '/escalations/' + created.data.caseId;
    assert.deepEqual((await apis[1]('/escalations', undefined, 'mock-triage')).data, []);
    assert.equal((await apis[1]('/escalations', undefined, 'mock-reception')).status, 403);
    assert.equal((await apis[1](casePath + '/assign', { assigneeId: 'NUR001' }, 'mock-reception')).status, 403);
    assert.equal((await apis[1](casePath + '/assign', { assigneeId: 'admin-demo' }, 'mock-supervisor')).status, 400);
    const assigned = await Promise.all(apis.map(api => api(casePath + '/assign', { assigneeId: 'NUR001' }, 'mock-supervisor')));
    assert.deepEqual(assigned.map(item => item.status).sort(), [200, 409]);
    assert.equal((await restarted('/escalations', undefined, 'mock-triage')).data[0].caseId, created.data.caseId);
    assert.equal((await restarted(casePath, { status: 'RESOLVED' }, 'mock-triage', undefined, 'PATCH')).status, 409);
    assert.equal((await restarted(casePath, { status: 'ACCEPTED' }, 'mock-triage', undefined, 'PATCH')).data.status, 'ACCEPTED');
    assert.equal((await apis[0](casePath, { status: 'RESOLVED' }, 'mock-triage', undefined, 'PATCH')).data.status, 'RESOLVED');
    assert.equal((await apis[1]('/escalations', undefined, 'mock-supervisor')).data[0].status, 'RESOLVED');
    const cardiac = await apis[0]('/escalations', { summary: 'Cardiology callback', priority: 'ROUTINE', callId: 'cardiac-call', departmentId: 'cardiology' }, 'mock-service');
    assert.equal(cardiac.status, 201);
    const cardiacPath = '/escalations/' + cardiac.data.caseId;
    assert.equal((await apis[0](cardiacPath + '/assign', { assigneeId: 'NUR001' }, 'mock-supervisor')).status, 409);
    assert.equal((await apis[0](cardiacPath + '/assign', { assigneeId: 'NUR002' }, 'mock-supervisor')).status, 200);
    assert.equal((await restarted(cardiacPath, { status: 'ACCEPTED' }, 'mock-triage-2', undefined, 'PATCH')).status, 200);
  });
  await t.test('confirmed scan and review remain linked and delay moves only the approved review', async () => {
    const patient = tokens[0];
    const other = tokens[1];
    const path = '/diagnostic-orders/order-scan-1';
    const otherPath = '/diagnostic-orders/order-scan-2';
    assert.equal((await apis[1](path, undefined, other)).status, 404);
    assert.equal((await apis[0]('/diagnostic-orders', undefined, patient)).data.length, 1);
    assert.equal((await apis[0](path + '/slots', undefined, patient)).data.length, 5);
    assert.equal((await apis[1](path + '/visit-options', undefined, other)).status, 404);
    const options = await apis[0](path + '/visit-options', undefined, patient);
    assert.equal(options.data[0].scan.slotId, 'scan-2');
    assert.equal(options.data[0].review.slotId, 'review-1');
    const request = { scanSlotId: 'scan-1', reviewSlotId: 'review-1', expectedReadyAt: '2030-01-15T11:00:00+05:30', confirmedByPatient: true };
    assert.equal((await apis[0](path + '/book', { ...request, confirmedByPatient: false }, patient, 'no-consent')).status, 400);
    assert.equal((await apis[0](path + '/book', { ...request, expectedReadyAt: '2030-01-15T13:00:00+05:30' }, patient, 'too-early')).status, 409);
    assert.equal((await apis[0](path + '/book', { ...request, expectedReadyAt: '2030-02-31T11:00:00+05:30' }, patient, 'bad-date')).status, 400);
    const confirmed = await apis[0](path + '/book', request, patient, 'scan-book');
    assert.equal(confirmed.status, 201);
    assert.equal(confirmed.data.scan.status, 'CONFIRMED');
    assert.equal(confirmed.data.review.status, 'CONFIRMED');
    assert.equal(confirmed.data.report.status, 'SCHEDULED');
    assert.deepEqual(await apis[1](path + '/book', request, patient, 'scan-book'), confirmed);
    const rejected = await apis[1](otherPath + '/book', { ...request, scanSlotId: 'scan-2' }, other, 'compete');
    assert.equal(rejected.status, 409);
    assert.equal(rejected.data.code, 'SLOT_UNAVAILABLE');
    assert.ok((await apis[1](otherPath + '/slots', undefined, other)).data.some(slot => slot.slotId === 'scan-2'));
    assert.equal((await apis[0](path + '/report', { status: 'DELAYED', expectedReadyAt: '2030-01-15T14:00:00+05:30' }, patient)).status, 403);
    const delayed = await apis[1](path + '/report', { status: 'DELAYED', expectedReadyAt: '2030-01-15T14:00:00+05:30', delayReason: 'Synthetic delay' }, 'mock-service');
    assert.equal(delayed.status, 200);
    assert.equal(delayed.data.reviewNeedsReschedule, true);
    const replacement = (await apis[0](path + '/visit-options', undefined, patient)).data[0];
    assert.equal(replacement.review.slotId, 'review-2');
    assert.equal(replacement.approvalId, delayed.data.reviewApproval.approvalId);
    assert.equal(replacement.scan.slotId, confirmed.data.scan.slotId);
    assert.deepEqual(delayed.data.scan, confirmed.data.scan);
    assert.deepEqual(delayed.data.review, confirmed.data.review);
    assert.deepEqual((await apis[1](path + '/slots', undefined, patient)).data.map(slot => slot.slotId), ['review-2', 'review-3']);
    assert.equal((await apis[0]('/appointments/' + confirmed.data.review.appointmentId + '/reschedule', booking, patient, 'bypass')).data.code, 'LINKED_APPOINTMENT');
    assert.equal((await apis[0](path + '/review/reschedule', { slotId: 'review-2', confirmedByPatient: false }, patient, 'no-consent')).status, 400);
    assert.equal((await apis[0](path + '/review/reschedule', { slotId: 'review-1', confirmedByPatient: true, approvalId: delayed.data.reviewApproval.approvalId }, patient, 'too-early')).status, 409);
    const approvalId = delayed.data.reviewApproval.approvalId;
    assert.equal(delayed.data.reviewApproval.status, 'AWAITING_PATIENT');
    assert.equal((await apis[0](path + '/review/reschedule', { slotId: 'review-2', confirmedByPatient: true }, patient, 'missing-approval')).data.code, 'APPROVAL_REQUIRED');
    const delayEvents = (await events()).data.filter(event => event.type === 'report.delayed');
    assert.equal(delayEvents.length, 1);
    assert.equal(delayEvents[0].approvalId, approvalId);
    const fresh = await start();
    const newToken = await verify(fresh, '100001');
    assert.notEqual(newToken, patient);
    assert.equal((await fresh(path, undefined, newToken)).data.reviewApproval.approvalId, approvalId);
    assert.equal((await fresh(path + '/review/reschedule', { slotId: 'review-2', confirmedByPatient: true, approvalId }, other, 'unauthorized-approval')).status, 404);
    const { createNotificationRunner } = await import('../apps/web/notification-worker.mjs');
    const { createMockWhatsAppSender } = await import('../apps/web/whatsapp-notifications.mjs');
    const serviceApi = {
      events: async () => delayEvents,
      claimReportDelay: async (id) => (await fresh('/notifications/report-delays/' + id + '/claim', {}, 'mock-service')).data,
      reportDelayRoute: async (id) => (await fresh('/notifications/report-delays/' + id + '/route', undefined, 'mock-service')).data,
      reportDelayCallback: async (id) => (await fresh('/notifications/report-delays/' + id + '/callback', {}, 'mock-service')).data,
      recordDelivery: async (id, status) => (await fresh('/notifications/deliveries', { eventId: id, status }, 'mock-service')).data,
    };
    const sender = createMockWhatsAppSender();
    const run = createNotificationRunner({ serviceApi, sender });
    assert.equal((await run())[0].status, 'DELIVERED');
    assert.equal(sender.sent.size, 1);
    assert.equal((await run())[0].reason, 'ALREADY_HANDLED');
    assert.equal(sender.sent.size, 1);
    const move = { slotId: 'review-2', confirmedByPatient: true, approvalId };
    const moved = await fresh(path + '/review/reschedule', move, newToken, 'move-review');
    assert.equal(moved.status, 200);
    assert.equal(moved.data.reviewNeedsReschedule, false);
    assert.equal(moved.data.reviewApproval.status, 'APPROVED');
    assert.equal(moved.data.reviewApproval.approvedSlotId, 'review-2');
    assert.deepEqual(moved.data.scan, confirmed.data.scan);
    assert.equal(moved.data.review.appointmentId, confirmed.data.review.appointmentId);
    assert.equal(moved.data.review.slotId, 'review-2');
    assert.deepEqual(await apis[1](path + '/review/reschedule', move, patient, 'move-review'), moved);
    assert.equal((await apis[0](path + '/report', { status: 'DELAYED', expectedReadyAt: '2030-01-15T14:00:00+05:30' }, 'mock-service')).status, 200);
    assert.equal((await events()).data.filter(event => event.type === 'report.delayed').length, 1);
    assert.ok((await apis[1](otherPath + '/slots', undefined, other)).data.some(slot => slot.slotId === 'review-1'));
    const ready = await apis[0](path + '/report', { status: 'READY', actualReadyAt: '2030-01-15T14:45:00+05:30' }, 'mock-service');
    assert.equal(ready.data.report.status, 'READY');
    assert.equal(ready.data.reviewNeedsReschedule, false);
    const allEvents = (await events()).data;
    assert.equal(allEvents.length, 7);
    assert.deepEqual(allEvents.slice(-4).map(event => event.type), ['appointment.confirmed', 'appointment.confirmed', 'report.delayed', 'appointment.rescheduled']);
    assert.equal(allEvents.at(-1).appointmentId, moved.data.review.appointmentId);
  });
  await t.test('synthetic hospital adapter implements lookup, reconciliation, and cancellation', async () => {
    const { createSyntheticHospitalAdapter } = await import('../apps/api/hospital/synthetic-adapter.mjs');
    const { diagnosticSlots } = await import('../apps/api/hospital/synthetic-fixtures.mjs');
    const adapter = createSyntheticHospitalAdapter(pools[0], diagnosticSlots);
    assert.equal((await adapter.getPatient('100001')).dob, '1990-01-01');
    assert.equal(await adapter.getPatient('999999'), null);
    assert.equal(adapter.listDepartments().length, 4);
    assert.equal(adapter.listDoctors('cardiology').length, 5);
    assert.equal(adapter.listNurses('cardiology')[0].staffId, 'NUR002');
    assert.equal((await adapter.getPatientHistory('100001')).historyReference, 'HIST-00001');
    assert.equal((await adapter.getOrder('order-scan-1')).patientExternalId, '100001');
    assert.equal((await adapter.getReportStatus('order-scan-1')).status, 'READY');
    const availability = await adapter.listAvailability('scan-resource', '2030-01-15');
    assert.ok(!availability.some(slot => slot.externalId === 'scan-1'));
    assert.equal(availability.find(slot => slot.externalId === 'scan-2').status, 'available');
    const slot = diagnosticSlots.find(slot => slot.slotId === 'scan-2');
    const request = { idempotencyKey: 'adapter-contract-demo', patientExternalId: '100002', items: [{
      slotExternalId: slot.slotId, resourceExternalIds: [slot.doctorId], serviceExternalId: slot.serviceId, startsAt: slot.startsAt, endsAt: slot.endsAt,
    }] };
    const outcome = await adapter.createBooking(request);
    assert.equal(outcome.state, 'confirmed');
    assert.deepEqual(await adapter.reconcileBooking(request.idempotencyKey), outcome);
    assert.deepEqual(await adapter.createBooking(request), outcome);
    assert.equal((await adapter.createBooking({ ...request, patientExternalId: '100001' })).failureCode, 'REQUEST_KEY_REUSED');
    assert.equal((await adapter.cancelBooking(outcome.savedBookings[0].bookingRef, 'Synthetic cancellation')).cancelled, true);
    assert.equal((await adapter.listAvailability('scan-resource', '2030-01-15')).find(slot => slot.externalId === 'scan-2').status, 'available');
  });
  await t.test('failed review change keeps both original reservations and creates no event', async () => {
    const path = '/diagnostic-orders/order-scan-1';
    const otherPath = '/diagnostic-orders/order-scan-2';
    const created = await restarted(otherPath + '/book', { scanSlotId: 'scan-2', reviewSlotId: 'review-3', expectedReadyAt: '2030-01-15T13:00:00+05:30', confirmedByPatient: true }, tokens[1], 'second-linked');
    assert.equal(created.status, 201);
    const before = await restarted(path, undefined, tokens[0]);
    const beforeEvents = (await events()).data.length;
    const conflict = await restarted(path + '/review/reschedule', { slotId: 'review-3', confirmedByPatient: true }, tokens[0], 'occupied-review');
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.code, 'SLOT_UNAVAILABLE');
    assert.deepEqual(await restarted(path, undefined, tokens[0]), before);
    assert.equal((await events()).data.length, beforeEvents);
  });
  await t.test('after-call delay routes by current consent and supersedes stale approval requests', async () => {
    const path = '/diagnostic-orders/order-scan-2';
    const patient = tokens[1];
    const preference = '/notifications/preferences';
    const update = (expectedReadyAt) => restarted(path + '/report', { status: 'DELAYED', expectedReadyAt }, 'mock-service');
    assert.deepEqual((await restarted(preference, undefined, patient)).data, { whatsappOptIn: false, smsOptIn: false });
    assert.deepEqual((await restarted(preference, { whatsappOptIn: false, smsOptIn: true }, patient, undefined, 'PATCH')).data, { whatsappOptIn: false, smsOptIn: true });
    const first = await update('2030-01-16T11:00:00+05:30');
    assert.equal(first.status, 200);
    const firstId = first.data.reviewApproval.approvalId;
    const getDelays = async () => (await events()).data.filter(event => event.type === 'report.delayed' && event.patientId === '100002');
    const firstEvent = (await getDelays())[0];
    assert.equal((await update('2030-01-16T11:00:00+05:30')).data.reviewApproval.approvalId, firstId);
    assert.equal((await getDelays()).length, 1);
    const { createNotificationRunner } = await import('../apps/web/notification-worker.mjs');
    const { createMockWhatsAppSender } = await import('../apps/web/whatsapp-notifications.mjs');
    const makeApi = (api, eventList) => ({
      events: async () => eventList,
      claimReportDelay: async id => (await api('/notifications/report-delays/' + id + '/claim', {}, 'mock-service')).data,
      reportDelayRoute: async id => (await api('/notifications/report-delays/' + id + '/route', undefined, 'mock-service')).data,
      reportDelayCallback: async id => (await api('/notifications/report-delays/' + id + '/callback', {}, 'mock-service')).data,
      recordDelivery: async (id, status) => (await api('/notifications/deliveries', { eventId: id, status }, 'mock-service')).data,
    });
    const sender = createMockWhatsAppSender();
    const messages = [];
    const smsSender = { async sendMessage(message) { messages.push(message); return { status: 'SENT' }; } };
    const runs = apis.map(api => createNotificationRunner({ serviceApi: makeApi(api, [firstEvent]), sender, smsSender }));
    const race = await Promise.all(runs.map(run => run()));
    assert.equal(race.flat().filter(result => result.status === 'SENT').length, 1);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].recipient, '+12025550102');
    assert.equal(sender.sent.size, 0);
    assert.equal((await runs[0]())[0].reason, 'ALREADY_HANDLED');
    const second = await update('2030-01-16T12:00:00+05:30');
    assert.equal(second.status, 200);
    assert.notEqual(second.data.reviewApproval.approvalId, firstId);
    const stale = await restarted(path + '/review/reschedule', { slotId: 'review-3', approvalId: firstId, confirmedByPatient: true }, patient, 'old-approval');
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code, 'APPROVAL_CHANGED');
    assert.deepEqual((await restarted(path + '/slots', undefined, patient)).data, []);
    assert.equal((await restarted(preference, { whatsappOptIn: false, smsOptIn: false }, patient, undefined, 'PATCH')).status, 200);
    const secondEvent = (await getDelays()).at(-1);
    const run = createNotificationRunner({ serviceApi: makeApi(restarted, [secondEvent]), sender, smsSender });
    const { runReportDelayLoop } = await import('../apps/web/report-delay-loop.mjs');
    const controller = new AbortController();
    let callback;
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      await runReportDelayLoop({ serviceApi: makeApi(restarted, [secondEvent]), sender, smsSender, intervalMs: 100, signal: controller.signal,
        onResults(results) { callback = results[0]; controller.abort(); },
      });
    } finally { clearTimeout(timeout); }
    assert.equal(callback.status, 'CALLBACK_QUEUED');
    assert.equal(messages.length, 1);
    assert.equal((await run())[0].reason, 'ALREADY_HANDLED');
    const callbackReplay = await restarted('/notifications/report-delays/' + secondEvent.eventId + '/callback', {}, 'mock-service');
    assert.equal(callbackReplay.data.caseId, callback.caseId);
    const casePath = '/escalations/' + callback.caseId;
    assert.equal((await restarted(casePath + '/callback-contact', undefined, 'mock-triage')).status, 404);
    assert.equal((await restarted(casePath + '/assign', { assigneeId: 'NUR001' }, 'mock-supervisor')).status, 200);
    assert.equal((await restarted(casePath + '/callback-contact', undefined, patient)).status, 403);
    assert.equal((await restarted(casePath + '/callback-contact', undefined, 'mock-triage')).data.recipient, '+12025550102');
    const unchanged = await restarted(path, undefined, patient);
    assert.deepEqual(unchanged.data.scan, first.data.scan);
    assert.deepEqual(unchanged.data.review, first.data.review);
    assert.equal(unchanged.data.reviewApproval.status, 'AWAITING_PATIENT');
    const recovered = await restarted(path + '/report', { status: 'READY', actualReadyAt: '2030-01-16T09:00:00+05:30' }, 'mock-service');
    assert.equal(recovered.data.reviewApproval.status, 'NO_LONGER_REQUIRED');
    assert.equal(recovered.data.reviewNeedsReschedule, false);
  });
  t.diagnostic(`Competition: ${results.map(result => result.status).join(' / ')}; concurrent retries: same appointment; three committed consultation events; diagnostic and adapter checks passed.`);
});
