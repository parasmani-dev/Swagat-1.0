import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMockApi } from '../apps/api/server.mjs';
import { createPhoneStub } from '../apps/phone-agent/server.mjs';
import { createWebServer } from '../apps/web/server.mjs';
import { createMockWhatsAppSender, createWhatsAppNotificationWorker } from '../apps/web/whatsapp-notifications.mjs';
import { makeOpenApi } from '../packages/contracts/index.mjs';

async function start(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}
function api(origin) {
  return async (path, { method = 'GET', body, token, key } = {}) => {
    const response = await fetch(origin + '/v1' + path, {
      method,
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
}
async function verify(request, patientId) {
  const challenge = await request('/verification/challenges', { method: 'POST', body: { patientId } });
  assert.equal(challenge.status, 201);
  const session = await request('/verification/confirm', { method: 'POST', body: {
    challengeId: challenge.data.challengeId, code: '123456',
  } });
  assert.equal(session.status, 200);
  return session.data.accessToken;
}
const booking = slotId => ({ slotId, confirmedByPatient: true });

test('committed OpenAPI matches the shared contract', async () => {
  const raw = await readFile(new URL('../docs/openapi.json', import.meta.url), 'utf8');
  assert.deepEqual(JSON.parse(raw), makeOpenApi());
});

test('verified patient can book and reschedule; retries emit one event per change', async t => {
  const request = api(await start(t, createMockApi()));
  const token = await verify(request, '100001');
  const other = await verify(request, '100002');
  const input = { method: 'POST', body: booking('slot-1'), token, key: 'booking-1' };
  assert.equal((await request('/appointments', { ...input, token: undefined })).status, 401);
  const first = await request('/appointments', input);
  assert.equal(first.status, 201);
  assert.deepEqual(await request('/appointments', input), first);
  assert.equal((await request('/appointments', { ...input, body: booking('slot-2') })).status, 409);
  const path = '/appointments/' + first.data.appointmentId;
  assert.equal((await request(path, { token: other })).status, 404);
  assert.deepEqual((await request(path, { token })).data, first.data);
  const rescheduled = await request(path + '/reschedule', { ...input, body: booking('slot-2') });
  assert.equal(rescheduled.status, 200);
  assert.equal(rescheduled.data.slotId, 'slot-2');
  assert.deepEqual((await request('/slots')).data.map(slot => slot.slotId), ['slot-1']);
  const events = (await request('/notifications/events', { token: 'mock-service' })).data;
  assert.deepEqual(events.map(event => event.type), ['appointment.confirmed', 'appointment.rescheduled']);
  assert.equal((await request('/notifications/consent/100001', { token: 'mock-service' })).data.whatsappOptIn, true);
  assert.equal((await request('/notifications/consent/100002', { token: 'mock-service' })).data.whatsappOptIn, false);
  const receipt = { method: 'POST', token: 'mock-service', body: { eventId: events[0].eventId, status: 'DELIVERED' } };
  assert.equal((await request('/notifications/deliveries', receipt)).status, 200);
  const late = await request('/notifications/deliveries', { ...receipt, body: { ...receipt.body, status: 'SENT' } });
  assert.equal(late.data.status, 'DELIVERED');
});

test('competing mock bookings have one winner', async t => {
  const request = api(await start(t, createMockApi()));
  const tokens = await Promise.all([verify(request, '100001'), verify(request, '100002')]);
  const outcomes = await Promise.all(tokens.map(token =>
    request('/appointments', { method: 'POST', body: booking('slot-1'), key: 'first', token })));
  assert.deepEqual(outcomes.map(outcome => outcome.status).sort(), [201, 409]);
});

test('supervisor assigns the sensitive case and the assigned nurse can accept it', async t => {
  const request = api(await start(t, createMockApi()));
  const created = await request('/escalations', { method: 'POST', token: 'mock-service', body: {
    summary: 'Synthetic escalation', priority: 'SENSITIVE', callId: 'call-demo',
  } });
  assert.equal(created.status, 201);
  const path = '/escalations/' + created.data.caseId;
  const assign = { method: 'POST', body: { assigneeId: 'triage-demo' } };
  assert.equal((await request(path + '/assign', { ...assign, token: 'mock-reception' })).status, 403);
  assert.equal((await request(path + '/assign', { ...assign, token: 'mock-supervisor' })).data.status, 'ASSIGNED');
  assert.equal((await request(path, { method: 'PATCH', token: 'mock-triage',
    body: { status: 'ACCEPTED' } })).data.status, 'ACCEPTED');
});

test('phone fixture returns a Twilio Connect/Stream response', async t => {
  const origin = await start(t, createPhoneStub());
  const response = await fetch(origin + '/twilio/inbound', { method: 'POST' });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/xml/);
  assert.match(await response.text(), /<Connect><Stream url="wss:\/\/voice\.example\.invalid\/twilio\/media">/);
});

test('patient portal serves the installable shell and shared client surface', async t => {
  const origin = await start(t, createWebServer());
  const page = await fetch(origin + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Swagat patient portal/);
  const manifest = await fetch(origin + '/manifest.json');
  assert.equal(manifest.status, 200);
  assert.equal((await manifest.json()).display, 'standalone');
});

test('WhatsApp worker respects opt-in and deduplicates by appointment event', async () => {
  const sender = createMockWhatsAppSender();
  const consent = async patientId => ({ whatsappOptIn: patientId === '100001' });
  const deliver = createWhatsAppNotificationWorker({ serviceApi: { consent }, sender });
  const event = { eventId: 'event-1', type: 'appointment.confirmed', patientId: '100001', appointmentId: 'appt-1' };
  assert.equal((await deliver(event)).status, 'DELIVERED');
  assert.equal((await deliver(event)).status, 'DELIVERED');
  assert.equal(sender.sent.size, 1);
  assert.equal((await deliver({ ...event, eventId: 'event-2', patientId: '100002' })).reason, 'NO_WHATSAPP_OPT_IN');
  assert.equal((await deliver({ ...event, eventId: 'event-3', type: 'unsupported' })).reason, 'UNSUPPORTED_EVENT');
});
