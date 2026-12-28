import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createPostgresApi } from '../apps/api/server.mjs';
import { createMockWhatsAppSender, createWhatsAppNotificationWorker } from '../apps/web/whatsapp-notifications.mjs';

const connectionString = process.env.TEST_DATABASE_URL;
const booking = slotId => ({ slotId, confirmedByPatient: true });
const cancel = { confirmedByPatient: true };
const future = () => Date.parse('2030-01-01T00:00:00Z');

async function environment(t) {
  const { Pool } = await import('pg');
  const schema = 'test_cancel_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const servers = [];
  const pools = [];
  t.after(async () => {
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    for (const pool of pools) await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  async function start(clock = future) {
    const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
    pools.push(pool);
    const server = await createPostgresApi({ pool, clock });
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/v1`;
    const request = async (path, body, token, key, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(base + path, { method, headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
      }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, data: await response.json() };
    };
    request.baseUrl = base;
    return request;
  }
  return { start, admin, schema };
}
async function verify(api, patientId) {
  const challenge = await api('/verification/challenges', { patientId });
  const session = await api('/verification/confirm', { challengeId: challenge.data.challengeId, code: '123456' });
  assert.equal(session.status, 200);
  return session.data.accessToken;
}
const events = api => api('/notifications/events', undefined, 'mock-service').then(result => result.data);

test('consultation cancellation requires confirmation, preserves history and releases exactly one reservation', { skip: !connectionString }, async t => {
  const { start } = await environment(t);
  const [api, otherApi] = [await start(), await start()];
  const patient = await verify(api, '100001');
  const other = await verify(otherApi, '100002');
  const created = await api('/appointments', booking('slot-1'), patient, 'initial');
  assert.equal(created.status, 201);
  const path = '/appointments/' + created.data.appointmentId;
  const listing = (await api('/appointments', undefined, patient)).data;
  assert.equal(listing.length, 1);
  assert.equal(listing[0].kind, 'CONSULTATION');
  assert.equal(listing[0].slot.startsAt, '2030-01-15T09:00:00+05:30');
  assert.deepEqual((await otherApi('/appointments', undefined, other)).data, []);
  assert.equal((await api('/appointments')).status, 401);
  assert.equal((await api(path + '/cancel', cancel, undefined, 'no-auth')).status, 401);
  assert.equal((await api(path + '/cancel', cancel, 'mock-supervisor', 'staff')).status, 403);
  assert.equal((await api(path + '/cancel', cancel, other, 'other')).status, 404);
  assert.equal((await api(path + '/cancel', { confirmedByPatient: false }, patient, 'declined')).status, 400);
  assert.equal((await api(path + '/cancel', {}, patient, 'missing-confirmation')).status, 400);
  assert.equal((await api(path + '/cancel', cancel, patient)).data.code, 'REQUEST_KEY_REQUIRED');
  assert.equal((await api(path + '/cancel', { ...cancel, expectedSlotId: 'slot-2' }, patient, 'stale-slot')).data.code, 'APPOINTMENT_CHANGED');
  assert.equal((await api(path + '/cancel', { ...cancel, reason: 'x'.repeat(501) }, patient, 'oversize')).status, 400);
  const pastApi = await start(() => Date.parse('2030-01-15T09:00:00+05:30'));
  assert.equal((await pastApi(path + '/cancel', cancel, patient, 'started')).data.code, 'APPOINTMENT_STARTED');
  assert.equal((await api(path, undefined, patient)).data.status, 'CONFIRMED');
  const payload = { ...cancel, reason: 'Patient changed plans', expectedSlotId: 'slot-1' };
  const concurrent = await Promise.all([api, otherApi].map(server => server(path + '/cancel', payload, patient, 'cancel-first')));
  assert.deepEqual(concurrent[0], concurrent[1]);
  assert.equal(concurrent[0].status, 200);
  assert.equal(concurrent[0].data.status, 'CANCELLED');
  assert.equal(concurrent[0].data.appointmentId, created.data.appointmentId);
  assert.equal((await api(path + '/cancel', { ...cancel, reason: 'Different reason' }, patient, 'cancel-first')).data.code, 'REQUEST_KEY_REUSED');
  assert.deepEqual(await api(path + '/cancel', cancel, patient, 'new-key'), concurrent[0]);
  assert.equal((await api(path + '/reschedule', booking('slot-2'), patient, 'cannot-reschedule')).data.code, 'APPOINTMENT_CANCELLED');
  assert.deepEqual((await api('/slots?doctorId=DR001')).data.filter(slot => slot.startsAt.startsWith('2030-01-15')).map(slot => slot.slotId), ['slot-1', 'slot-2']);
  const replacement = await otherApi('/appointments', booking('slot-1'), other, 'rebook');
  assert.equal(replacement.status, 201);
  assert.notEqual(replacement.data.appointmentId, created.data.appointmentId);
  const restarted = await start();
  assert.equal((await restarted(path, undefined, patient)).data.status, 'CANCELLED');
  assert.deepEqual(await restarted(path + '/cancel', payload, patient, 'cancel-first'), concurrent[0]);
  assert.deepEqual((await restarted('/appointments', undefined, patient)).data.map(item => item.status), ['CANCELLED']);
  const cancelled = (await events(restarted)).filter(event => event.type === 'appointment.cancelled');
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].appointmentId, created.data.appointmentId);
  const sender = createMockWhatsAppSender();
  const deliver = createWhatsAppNotificationWorker({ serviceApi: { consent: async () => ({ whatsappOptIn: true }), recipient: async () => ({ recipient: '+12025550101' }) }, sender });
  assert.equal((await deliver(cancelled[0])).status, 'DELIVERED');
  assert.equal(sender.sent.size, 1);
  let captured;
  const capture = createWhatsAppNotificationWorker({ serviceApi: { consent: async () => ({ whatsappOptIn: true }), recipient: async () => ({ recipient: '+12025550101' }) }, sender: { async sendTemplate(message) { captured = message; return { status: 'SENT' }; } } });
  assert.equal((await capture(cancelled[0])).status, 'SENT');
  assert.equal(captured.template, 'swagat_appointment_cancelled');
  assert.equal(captured.recipient, '+12025550101');
  const optedOut = createWhatsAppNotificationWorker({ serviceApi: { consent: async () => ({ whatsappOptIn: false }) }, sender });
  assert.equal((await optedOut(cancelled[0])).reason, 'NO_WHATSAPP_OPT_IN');
  const replacementPath = '/appointments/' + replacement.data.appointmentId;
  const concurrentKeys = await Promise.all([api, otherApi].map((server, i) => server(replacementPath + '/cancel', cancel, other, 'different-key-' + i)));
  assert.deepEqual(concurrentKeys[0], concurrentKeys[1]);
  assert.equal(concurrentKeys[0].data.status, 'CANCELLED');
  assert.equal((await events(api)).filter(event => event.type === 'appointment.cancelled').length, 2);
});

test('concurrent cancellation competes safely with rescheduling and another patient booking', { skip: !connectionString }, async t => {
  const { start } = await environment(t);
  const [api, second] = [await start(), await start()];
  const patient = await verify(api, '100001');
  const other = await verify(second, '100002');
  const first = await api('/appointments', booking('slot-1'), patient, 'book');
  const path = '/appointments/' + first.data.appointmentId;
  const [cancelled, rescheduled] = await Promise.all([
    api(path + '/cancel', cancel, patient, 'cancel-race'), second(path + '/reschedule', booking('slot-2'), patient, 'move-race'),
  ]);
  assert.equal(cancelled.status, 200);
  assert.ok([200, 409].includes(rescheduled.status));
  if (rescheduled.status === 409) assert.equal(rescheduled.data.code, 'APPOINTMENT_CANCELLED');
  assert.equal((await api(path, undefined, patient)).data.status, 'CANCELLED');
  assert.equal((await api('/slots?doctorId=DR001')).data.filter(slot => slot.startsAt.startsWith('2030-01-15')).length, 2);
  const another = await api('/appointments', booking('slot-1'), patient, 'book-again');
  const anotherPath = '/appointments/' + another.data.appointmentId;
  const [release, compete] = await Promise.all([
    api(anotherPath + '/cancel', cancel, patient, 'release'), second('/appointments', booking('slot-1'), other, 'compete'),
  ]);
  assert.equal(release.status, 200);
  assert.ok([201, 409].includes(compete.status));
  if (compete.status === 409) assert.equal((await second('/appointments', booking('slot-1'), other, 'compete')).status, 201);
  const list = await second('/appointments', undefined, other);
  assert.equal(list.data.filter(item => item.status === 'CONFIRMED' && item.slotId === 'slot-1').length, 1);
  assert.equal((await api('/slots?doctorId=DR001')).data.some(slot => slot.slotId === 'slot-1'), false);
  assert.equal((await events(api)).filter(event => event.type === 'appointment.cancelled').length, 2);
});

test('scan-only cancellation preserves the review and queues restricted staff follow-up', { skip: !connectionString }, async t => {
  const { start } = await environment(t);
  const api = await start();
  const patient = await verify(api, '100001');
  const other = await verify(api, '100002');
  const path = '/diagnostic-orders/order-scan-1';
  const booked = await api(path + '/book', { scanSlotId: 'scan-1', reviewSlotId: 'review-1', expectedReadyAt: '2030-01-15T11:00:00+05:30', confirmedByPatient: true }, patient, 'book-linked');
  assert.equal(booked.status, 201);
  const listed = (await api('/appointments', undefined, patient)).data;
  assert.deepEqual(listed.map(item => item.kind).sort(), ['REVIEW', 'SCAN']);
  assert.ok(listed.every(item => item.diagnosticOrderId === 'order-scan-1'));
  assert.equal((await api('/appointments/' + booked.data.scan.appointmentId + '/cancel', cancel, patient, 'bypass')).data.code, 'LINKED_APPOINTMENT');
  assert.equal((await api(path + '/cancel', cancel, patient, 'missing-scope')).status, 400);
  assert.equal((await api(path + '/cancel', { ...cancel, scope: 'SCAN' }, other, 'wrong-patient')).status, 404);
  assert.equal((await api(path + '/cancel', { ...cancel, scope: 'SCAN', expectedScanSlotId: 'scan-2' }, patient, 'stale-scan')).data.code, 'APPOINTMENT_CHANGED');
  const result = await api(path + '/cancel', { ...cancel, scope: 'SCAN' }, patient, 'scan-only');
  assert.equal(result.status, 200);
  assert.equal(result.data.scan.status, 'CANCELLED');
  assert.deepEqual(result.data.review, booked.data.review);
  assert.equal(result.data.report.status, 'CANCELLED');
  assert.equal(result.data.requiresStaffFollowUp, true);
  assert.equal(result.data.reviewNeedsReschedule, false);
  assert.ok(result.data.staffFollowUpCaseId);
  assert.deepEqual(await api(path + '/cancel', { ...cancel, scope: 'SCAN' }, patient, 'scan-only'), result);
  assert.deepEqual(await api(path + '/cancel', { ...cancel, scope: 'SCAN' }, patient, 'repeat-scan'), result);
  assert.equal((await api(path + '/cancel', { ...cancel, scope: 'BOTH' }, patient, 'scan-only')).data.code, 'REQUEST_KEY_REUSED');
  const available = (await api('/diagnostic-orders/order-scan-2/slots', undefined, other)).data.map(slot => slot.slotId);
  assert.ok(available.includes('scan-1'));
  assert.ok(!available.includes('review-1'));
  const casePath = '/escalations/' + result.data.staffFollowUpCaseId;
  assert.equal((await api(casePath + '/callback-contact', undefined, 'mock-triage')).status, 404);
  assert.equal((await api(casePath + '/assign', { assigneeId: 'NUR001' }, 'mock-supervisor')).status, 200);
  assert.equal((await api(casePath + '/callback-contact', undefined, 'mock-triage')).data.recipient, '+12025550101');
  assert.equal((await api(path + '/report', { status: 'READY', actualReadyAt: '2030-01-15T11:00:00+05:30' }, 'mock-service')).status, 409);
  const second = await api(path + '/cancel', { ...cancel, scope: 'REVIEW' }, patient, 'review-too');
  assert.equal(second.data.scan.status, 'CANCELLED');
  assert.equal(second.data.review.status, 'CANCELLED');
  assert.equal(second.data.requiresStaffFollowUp, false);
  assert.equal((await api(casePath + '/callback-contact', undefined, 'mock-triage')).status, 404);
  assert.equal((await api('/diagnostic-orders/order-scan-2/slots', undefined, other)).data.length, 5);
  assert.equal((await events(api)).filter(event => event.type === 'appointment.cancelled').length, 2);
  assert.equal((await api('/escalations', undefined, 'mock-supervisor')).data.length, 1);
});

test('review-only cancellation closes pending approval and stops outdated delay notifications, while scan/report continue', { skip: !connectionString }, async t => {
  const { start } = await environment(t);
  const api = await start();
  const patient = await verify(api, '100001');
  const path = '/diagnostic-orders/order-scan-1';
  const book = await api(path + '/book', { scanSlotId: 'scan-1', reviewSlotId: 'review-1', expectedReadyAt: '2030-01-15T11:00:00+05:30', confirmedByPatient: true }, patient, 'book');
  const delay = await api(path + '/report', { status: 'DELAYED', expectedReadyAt: '2030-01-15T14:00:00+05:30' }, 'mock-service');
  const reportEvent = (await events(api)).find(event => event.type === 'report.delayed');
  assert.equal(delay.data.reviewApproval.status, 'AWAITING_PATIENT');
  const cancelled = await api(path + '/cancel', { ...cancel, scope: 'REVIEW' }, patient, 'cancel-review');
  assert.equal(cancelled.status, 200);
  assert.deepEqual(cancelled.data.scan, book.data.scan);
  assert.equal(cancelled.data.review.status, 'CANCELLED');
  assert.equal(cancelled.data.report.status, 'DELAYED');
  assert.equal(cancelled.data.reviewApproval.status, 'NO_LONGER_REQUIRED');
  assert.equal(cancelled.data.reviewNeedsReschedule, false);
  assert.equal(cancelled.data.requiresStaffFollowUp, false);
  assert.deepEqual((await api(path + '/slots', undefined, patient)).data, []);
  assert.equal((await api('/notifications/report-delays/' + reportEvent.eventId + '/route', undefined, 'mock-service')).data.reason, 'STALE');
  assert.equal((await api(path + '/review/reschedule', { ...booking('review-2'), approvalId: delay.data.reviewApproval.approvalId }, patient, 'stale')).data.code, 'APPOINTMENT_CANCELLED');
  const ready = await api(path + '/report', { status: 'READY', actualReadyAt: '2030-01-15T14:00:00+05:30' }, 'mock-service');
  assert.equal(ready.data.report.status, 'READY');
  assert.equal(ready.data.scan.status, 'CONFIRMED');
  assert.equal((await api(path + '/cancel', { ...cancel, scope: 'SCAN' }, patient, 'finished-scan')).data.code, 'APPOINTMENT_STARTED');
  assert.equal((await events(api)).filter(event => event.type === 'appointment.cancelled').length, 1);
});

test('both linked cancellations are atomic, including when one appointment has started', { skip: !connectionString }, async t => {
  const { start } = await environment(t);
  const api = await start();
  const patient = await verify(api, '100002');
  const path = '/diagnostic-orders/order-scan-2';
  const book = await api(path + '/book', { scanSlotId: 'scan-2', reviewSlotId: 'review-2', expectedReadyAt: '2030-01-15T11:00:00+05:30', confirmedByPatient: true }, patient, 'book');
  assert.equal(book.status, 201);
  const later = await start(() => Date.parse('2030-01-15T09:00:00+05:30'));
  assert.equal((await later(path + '/cancel', { ...cancel, scope: 'BOTH' }, patient, 'after-start')).data.code, 'APPOINTMENT_STARTED');
  assert.deepEqual((await api(path, undefined, patient)).data, book.data);
  assert.equal((await events(api)).filter(event => event.type === 'appointment.cancelled').length, 0);
  const result = await api(path + '/cancel', { ...cancel, scope: 'BOTH' }, patient, 'both');
  assert.equal(result.status, 200);
  assert.equal(result.data.scan.status, 'CANCELLED');
  assert.equal(result.data.review.status, 'CANCELLED');
  assert.equal(result.data.requiresStaffFollowUp, false);
  assert.equal(result.data.report.status, 'CANCELLED');
  assert.equal((await events(api)).filter(event => event.type === 'appointment.cancelled').length, 2);
  assert.deepEqual(await api(path + '/cancel', { ...cancel, scope: 'BOTH' }, patient, 'both'), result);
  assert.equal((await api('/escalations', undefined, 'mock-supervisor')).data.length, 0);
});

test('pending appointment cancellation releases the hold and keeps the historical record', { skip: !connectionString }, async t => {
  const { start, admin, schema } = await environment(t);
  const api = await start();
  const patient = await verify(api, '100001');
  const other = await verify(api, '100002');
  const booked = await api('/appointments', booking('slot-1'), patient, 'booking');
  await admin.query(`UPDATE ${schema}.swagat_appointments SET status = 'PENDING' WHERE appointment_id = $1`, [booked.data.appointmentId]);
  assert.equal((await api('/slots?doctorId=DR001')).data.some(slot => slot.slotId === 'slot-1'), false);
  const pendingMove = await api('/appointments/' + booked.data.appointmentId + '/reschedule', booking('slot-2'), patient, 'pending-move');
  assert.equal(pendingMove.status, 200);
  assert.equal(pendingMove.data.status, 'PENDING');
  assert.deepEqual((await api('/appointments/' + booked.data.appointmentId, undefined, patient)).data, pendingMove.data);
  assert.ok((await api('/slots?doctorId=DR001')).data.some(slot => slot.slotId === 'slot-1'));
  assert.ok(!(await api('/slots?doctorId=DR001')).data.some(slot => slot.slotId === 'slot-2'));
  const cancelled = await api('/appointments/' + booked.data.appointmentId + '/cancel', cancel, patient, 'pending-cancel');
  assert.equal(cancelled.data.status, 'CANCELLED');
  assert.equal((await api('/appointments', booking('slot-2'), other, 'after-release')).status, 201);
  assert.equal((await api('/appointments/' + booked.data.appointmentId, undefined, patient)).data.status, 'CANCELLED');
});

test('cancellation and delayed-review approval serialize on the same diagnostic order', { skip: !connectionString }, async t => {
  const { start } = await environment(t);
  const [api, second] = [await start(), await start()];
  const patient = await verify(api, '100001');
  const path = '/diagnostic-orders/order-scan-1';
  const booked = await api(path + '/book', { scanSlotId: 'scan-1', reviewSlotId: 'review-1', expectedReadyAt: '2030-01-15T11:00:00+05:30', confirmedByPatient: true }, patient, 'book');
  const delayed = await api(path + '/report', { status: 'DELAYED', expectedReadyAt: '2030-01-15T14:00:00+05:30' }, 'mock-service');
  const [cancelled, moved] = await Promise.all([
    api(path + '/cancel', { ...cancel, scope: 'REVIEW' }, patient, 'cancel-race'),
    second(path + '/review/reschedule', { ...booking('review-2'), approvalId: delayed.data.reviewApproval.approvalId }, patient, 'move-race'),
  ]);
  assert.equal(cancelled.status, 200);
  assert.ok([200, 409].includes(moved.status));
  if (moved.status === 409) assert.equal(moved.data.code, 'APPOINTMENT_CANCELLED');
  const final = (await api(path, undefined, patient)).data;
  assert.equal(final.review.status, 'CANCELLED');
  assert.deepEqual(final.scan, booked.data.scan);
  assert.ok(['APPROVED','NO_LONGER_REQUIRED'].includes(final.reviewApproval.status));
  assert.equal(final.reviewNeedsReschedule, false);
  assert.equal((await events(api)).filter(event => event.type === 'appointment.cancelled').length, 1);
});

test('call disconnect after committed cancellation is safe to retry from a new verified session', { skip: !connectionString }, async t => {
  const { start, admin, schema } = await environment(t);
  const api = await start();
  const patient = await verify(api, '100001');
  const { createPatientApi } = await import('../apps/web/client.mjs');
  const firstCall = createPatientApi({ baseUrl: api.baseUrl, accessToken: patient });
  const appointment = await firstCall.book('slot-1', 'call-book');
  const listed = await firstCall.appointments();
  assert.equal(listed[0].appointmentId, appointment.appointmentId);
  assert.equal(listed[0].slot.startsAt, '2030-01-15T09:00:00+05:30');
  const disconnected = createPatientApi({ baseUrl: api.baseUrl, accessToken: patient, fetcher: async (url, options) => {
    const response = await fetch(url, options);
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    throw new Error('Simulated connection loss after database commit');
  } });
  await assert.rejects(disconnected.cancelAppointment(appointment.appointmentId, 'Patient request', 'call-cancel', 'slot-1'), /connection loss/);
  await admin.query(`UPDATE ${schema}.swagat_sessions SET expires_at = now() - interval '1 second' WHERE patient_id = $1`, ['100001']);
  assert.equal((await api('/appointments/' + appointment.appointmentId + '/cancel', cancel, patient, 'expired')).status, 403);
  const anotherServer = await start();
  const nextToken = await verify(anotherServer, '100001');
  const nextCall = createPatientApi({ baseUrl: anotherServer.baseUrl, accessToken: nextToken });
  const retried = await nextCall.cancelAppointment(appointment.appointmentId, 'Patient request', 'call-cancel', 'slot-1');
  assert.equal(retried.status, 'CANCELLED');
  assert.equal((await nextCall.appointment(appointment.appointmentId)).status, 'CANCELLED');
  assert.equal((await events(anotherServer)).filter(event => event.type === 'appointment.cancelled').length, 1);
  assert.ok((await anotherServer('/slots?doctorId=DR001')).data.some(slot => slot.slotId === 'slot-1'));
});

test('invalid cancellation targets and confirmation boundaries leave appointments unchanged', { skip: !connectionString }, async t => {
  const { start } = await environment(t);
  const api = await start();
  const patient = await verify(api, '100001');
  const orderPath = '/diagnostic-orders/order-scan-1';
  assert.equal((await api('/appointments/nonexistent/cancel', cancel, patient, 'unknown')).status, 404);
  assert.equal((await api('/diagnostic-orders/nonexistent/cancel', { ...cancel, scope: 'BOTH' }, patient, 'unknown-order')).status, 404);
  assert.equal((await api(orderPath + '/cancel', { ...cancel, scope: 'BOTH' }, patient, 'unbooked')).data.code, 'ORDER_NOT_BOOKED');
  const booked = await api(orderPath + '/book', { scanSlotId: 'scan-1', reviewSlotId: 'review-1', expectedReadyAt: '2030-01-15T11:00:00+05:30', confirmedByPatient: true }, patient, 'linked');
  assert.equal(booked.status, 201);
  for (const body of [{ scope: 'BOTH', confirmedByPatient: false }, { scope: 'BOTH' }, { ...cancel, scope: 'anything' }, { ...cancel, scope: 'SCAN', reason: 'a'.repeat(501) }]) {
    assert.equal((await api(orderPath + '/cancel', body, patient, randomUUID())).status, 400);
  }
  assert.equal((await api(orderPath + '/cancel', { ...cancel, scope: 'REVIEW' }, patient)).data.code, 'REQUEST_KEY_REQUIRED');
  assert.deepEqual((await api(orderPath, undefined, patient)).data, booked.data);
  const justBefore = await start(() => Date.parse('2030-01-15T08:00:00+05:30') - 1);
  const result = await justBefore(orderPath + '/cancel', { ...cancel, scope: 'BOTH' }, patient, 'before-start');
  assert.equal(result.status, 200);
  assert.equal(result.data.scan.status, 'CANCELLED');
  assert.equal(result.data.review.status, 'CANCELLED');
  const afterStart = await start(() => Date.parse('2030-01-15T15:00:00+05:30'));
  assert.deepEqual(await afterStart(orderPath + '/cancel', { ...cancel, scope: 'BOTH' }, patient, 'before-start'), result);
  assert.equal((await events(afterStart)).filter(event => event.type === 'appointment.cancelled').length, 2);
});

test('appointment cancellation supersedes older notifications and persistent claims prevent concurrent/restarted sends', { skip: !connectionString }, async t => {
  const { start } = await environment(t);
  const [api, second] = [await start(), await start()];
  const patient = await verify(api, '100001');
  const other = await verify(api, '100002');
  const appointment = await api('/appointments', booking('slot-1'), patient, 'book-before-delay');
  const path = '/appointments/' + appointment.data.appointmentId;
  await api(path + '/reschedule', booking('slot-2'), patient, 'reschedule-before-delay');
  await api(path + '/cancel', cancel, patient, 'cancel-before-delivery');
  const { createNotificationApi } = await import('../apps/web/client.mjs');
  const { createNotificationRunner } = await import('../apps/web/notification-worker.mjs');
  const captured = [];
  const sender = { async sendTemplate(message) { captured.push(message); return { status: 'DELIVERED' }; } };
  const serviceApis = [api, second].map(server => createNotificationApi({ baseUrl: server.baseUrl }));
  const runners = serviceApis.map(serviceApi => createNotificationRunner({ serviceApi, sender }));
  const outcomes = (await Promise.all(runners.map(run => run()))).flat();
  assert.equal(outcomes.filter(result => result.status === 'DELIVERED').length, 1);
  // Pending queries exclude superseded events before dispatch rather than returning skips.
  assert.equal(outcomes.filter(result => result.reason === 'STALE').length, 0);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].template, 'swagat_appointment_cancelled');
  assert.equal(captured[0].recipient, '+12025550101');
  const restarted = await start();
  const freshSender = createMockWhatsAppSender();
  const replay = createNotificationRunner({ serviceApi: createNotificationApi({ baseUrl: restarted.baseUrl }), sender: freshSender });
  const replayed = await replay();
  assert.equal(replayed.length, 0);
  assert.equal((await serviceApis[0].appointmentNotificationRoute(captured[0].idempotencyKey)).reason, 'ALREADY_HANDLED');
  assert.equal(freshSender.sent.size, 0);
  const another = await api('/appointments', booking('slot-1'), other, 'opt-out');
  const otherEvent = (await events(api)).find(event => event.appointmentId === another.data.appointmentId);
  assert.equal((await replay()).some(result => result.eventId === otherEvent.eventId), false);
  assert.equal((await serviceApis[0].appointmentNotificationRoute(otherEvent.eventId)).reason, 'NO_WHATSAPP_OPT_IN');
  assert.equal(freshSender.sent.size, 0);
  await api('/notifications/preferences', { whatsappOptIn: true, smsOptIn: false }, other, undefined, 'PATCH');
  assert.equal((await replay()).find(result => result.eventId === otherEvent.eventId).status, 'DELIVERED');
  assert.equal(freshSender.sent.size, 1);
  const fresh = await api('/appointments', booking('slot-2'), patient, 'new');
  const freshEvent = (await events(api)).find(event => event.appointmentId === fresh.data.appointmentId);
  assert.equal((await serviceApis[0].claimAppointmentNotification(freshEvent.eventId)).channel, 'WHATSAPP');
  await second('/appointments/' + fresh.data.appointmentId + '/cancel', cancel, patient, 'cancel-after-claim');
  assert.equal((await serviceApis[0].appointmentNotificationRoute(freshEvent.eventId)).reason, 'STALE');
  const cancellation = (await events(api)).find(event => event.appointmentId === fresh.data.appointmentId && event.type === 'appointment.cancelled');
  const failing = createNotificationRunner({ serviceApi: serviceApis[0], sender: { async sendTemplate() { throw new Error('Provider unavailable'); } } });
  const failed = (await failing()).find(result => result.eventId === cancellation.eventId);
  assert.equal(failed.status, 'FAILED');
  assert.equal((await replay()).some(result => result.eventId === cancellation.eventId), false);
  assert.equal((await serviceApis[0].claimAppointmentNotification(cancellation.eventId)).reason, 'IN_PROGRESS');
});

test('expired slots cannot be offered or reserved and existing appointments remain queryable', { skip: !connectionString }, async t => {
  const { start } = await environment(t);
  const earlier = await start();
  const patient = await verify(earlier, '100001');
  const booked = await earlier('/appointments', booking('slot-1'), patient, 'before-start');
  const current = await start(() => Date.parse('2030-01-15T09:15:00+05:30'));
  const other = await verify(current, '100002');
  assert.deepEqual((await current('/slots?doctorId=DR001')).data.filter(slot => slot.startsAt.startsWith('2030-01-15')).map(slot => slot.slotId), ['slot-2']);
  assert.equal((await current('/appointments', booking('slot-1'), other, 'past')).status, 409);
  const diagnosticPath = '/diagnostic-orders/order-scan-2';
  assert.ok((await current(diagnosticPath + '/slots', undefined, other)).data.every(slot => slot.serviceId === 'review'));
  assert.equal((await current(diagnosticPath + '/book', { scanSlotId: 'scan-2', reviewSlotId: 'review-1', expectedReadyAt: '2030-01-15T11:00:00+05:30', confirmedByPatient: true }, other, 'past-scan')).status, 409);
  assert.equal((await current('/appointments/' + booked.data.appointmentId, undefined, patient)).data.status, 'CONFIRMED');
  assert.equal((await current('/appointments/' + booked.data.appointmentId + '/cancel', cancel, patient, 'started')).data.code, 'APPOINTMENT_STARTED');
});

test('Meta appointment receipts survive early, duplicate and out-of-order statuses', { skip: !connectionString }, async t => {
  const { start, admin, schema } = await environment(t);
  const api = await start();
  const patient = await verify(api, '100001');
  const appointment = await api('/appointments', booking('slot-1'), patient, 'meta-receipt');
  assert.equal(appointment.status, 201);
  const event = (await events(api)).find(item => item.appointmentId === appointment.data.appointmentId);
  const { createNotificationApi } = await import('../apps/web/client.mjs');
  const { createNotificationRunner } = await import('../apps/web/notification-worker.mjs');
  const service = createNotificationApi({ baseUrl: api.baseUrl });
  const restarted = createNotificationApi({ baseUrl: (await start()).baseUrl });
  const messageId = 'fixture-meta-delivery';
  let sends = 0;
  const sender = {
    tracksMetaDelivery: true,
    async sendTemplate() {
      sends++;
      await service.recordMetaStatus(messageId, 'FAILED');
      return { status: 'SENT', messageId };
    },
  };
  await Promise.all([service, restarted].map(serviceApi => createNotificationRunner({ serviceApi, sender })()));
  assert.equal(sends, 1);
  async function checkStatus(status) {
    const { rows } = await admin.query(`SELECT d.message_id, d.event_id, d.status, r.status AS receipt_status
      FROM ${schema}.swagat_meta_whatsapp_deliveries d JOIN ${schema}.swagat_receipts r USING (event_id)
      WHERE d.event_id = $1`, [event.eventId]);
    assert.deepEqual(rows, [{ message_id: messageId, event_id: event.eventId, status, receipt_status: status }]);
  }
  await checkStatus('FAILED');
  await createNotificationRunner({ serviceApi: restarted, sender })();
  assert.equal(sends, 1);

  await Promise.all([
    service.recordMetaStatus(messageId, 'READ'),
    restarted.recordMetaStatus(messageId, 'DELIVERED'),
    restarted.recordMetaStatus(messageId, 'SENT'),
  ]);
  await restarted.recordMetaStatus(messageId, 'READ');
  await service.recordMetaStatus(messageId, 'FAILED');
  await checkStatus('READ');
});
