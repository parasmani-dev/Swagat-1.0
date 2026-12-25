import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMockApi } from '../apps/api/server.mjs';
import twilio from 'twilio';
import { createPhoneGreeting, createPhoneStub } from '../apps/phone-agent/server.mjs';
import { createCallRateLimiter } from '../apps/phone-agent/rate-limit.mjs';
import { createWebServer } from '../apps/web/server.mjs';
import { createApiClient } from '../apps/web/client.mjs';
import { createMockWhatsAppSender, createWhatsAppNotificationWorker } from '../apps/web/whatsapp-notifications.mjs';
import { createMetaWhatsAppSender, verifyMetaWebhookChallenge, verifyMetaWebhookSignature } from '../apps/web/meta-whatsapp.mjs';
import { createMetaWebhookHandler } from '../apps/web/meta-webhook.mjs';
import { createNotificationRunner } from '../apps/web/notification-worker.mjs';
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
  const session = await request('/patient-sessions', { method: 'POST', body: { patientId } });
  assert.equal(session.status, 201);
  return session.data.accessToken;
}
const booking = slotId => ({ slotId, confirmedByPatient: true });

test('blocked, unavailable and seeded booked slots cannot be offered or booked', async t => {
  const request = api(await start(t, createMockApi({ clock: () => Date.parse('2030-01-15T10:15:00+05:30') })));
  const token = await verify(request, '100001');
  const excluded = [
    'slot-extra-DR004-20300116-0-0',
    'slot-extra-DR005-20300117-1-0',
    'slot-DR002-2',
    'slot-1',
  ];
  const slots = (await request('/slots')).data;
  for (const slotId of excluded) {
    assert.ok(!slots.some(slot => slot.slotId === slotId));
    const result = await request('/appointments', { method: 'POST', token, key: slotId, body: booking(slotId) });
    assert.equal(result.status, 409);
  }
  assert.ok(slots.some(slot => slot.startsAt.startsWith('2030-01-16')));
});

test('Twilio greeting rejects missing and invalid signatures and unsupported content types', async t => {
  const authToken = 'synthetic-test-token';
  const webhookUrl = 'https://example.test/twilio/inbound';
  const origin = await start(t, await createPhoneGreeting({ authToken, webhookUrl }));
  const fields = { CallSid: 'CA-test', From: '+12025550101' };
  const signature = twilio.getExpectedTwilioSignature(authToken, webhookUrl, fields);
  const post = (headers, body = new URLSearchParams(fields)) =>
    fetch(origin + '/twilio/inbound', { method: 'POST', headers, body });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ 'x-twilio-signature': 'invalid' })).status, 403);
  assert.equal((await post({ 'x-twilio-signature': signature }, new URLSearchParams({
    ...fields, From: '+12025550102',
  }))).status, 403);
  assert.equal((await post({
    'x-twilio-signature': signature, 'content-type': 'application/json',
  }, JSON.stringify(fields))).status, 415);
  const response = await post({ 'x-twilio-signature': signature });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Hello! Welcome to Swagat\./);
});

test('demo staff routes require opt-in and reflect assignment, acceptance and no answer separately', async t => {
  const disabled = await start(t, createWebServer());
  for (const path of ['/staff', '/staff/cases', '/supervisor.html', '/triage', '/triage/cases', '/triage.html']) {
    assert.equal((await fetch(disabled + path)).status, 404, path);
  }
  const backend = await start(t, createMockApi());
  const service = api(backend);
  const create = callId => service('/escalations', {
    method: 'POST', token: 'mock-service', body: { callId, priority: 'ROUTINE', summary: 'Caller asked for help' },
  });
  const { data: caseItem } = await create('call-demo');
  await create('other-call');
  const web = await start(t, createWebServer({
    supervisorApi: createApiClient({ baseUrl: backend + '/v1', token: 'mock-supervisor' }),
    triageApi: createApiClient({ baseUrl: backend + '/v1', token: 'mock-triage' }),
    listUnansweredTransfers: async () => ['call-demo'],
  }));
  const list = path => fetch(web + path).then(response => response.json());
  const change = (path, headers = { 'content-type': 'application/json' }) =>
    fetch(web + path, { method: 'POST', headers, body: '{}' });
  for (const path of ['/staff', '/triage']) {
    assert.match(await (await fetch(web + path)).text(), /Local demo only/);
  }
  const assign = '/staff/cases/' + caseItem.caseId + '/assign';
  const accept = '/triage/cases/' + caseItem.caseId + '/accept';
  assert.deepEqual(await list('/triage/cases'), []);
  assert.equal((await change(accept)).status, 404);
  assert.equal((await change(assign, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await (await change(assign)).json()).status, 'ASSIGNED');
  assert.deepEqual((await list('/triage/cases')).map(item => item.caseId), [caseItem.caseId]);
  assert.equal((await change(assign)).status, 409);
  assert.equal((await (await change(accept)).json()).status, 'ACCEPTED');
  assert.equal((await change(accept)).status, 409);
  const cases = await list('/staff/cases');
  assert.equal(cases[0].status, 'ACCEPTED');
  assert.equal(cases[0].transferStatus, 'NO_ANSWER');
  assert.equal(cases[1].transferStatus, undefined);
});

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
  assert.deepEqual((await request('/slots?doctorId=DR001')).data.filter(slot => slot.startsAt.startsWith('2030-01-15')).map(slot => slot.slotId), ['slot-1']);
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
  const assign = { method: 'POST', body: { assigneeId: 'NUR001' } };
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

test('phone rate limiter blocks repeated callers within its window', () => {
  let now = 0;
  const limiter = createCallRateLimiter({ limit: 2, windowMs: 1000, clock: () => now });
  assert.equal(limiter.allow('+12025550101'), true);
  assert.equal(limiter.allow('+12025550101'), true);
  assert.equal(limiter.allow('+12025550101'), false);
  now = 1001;
  assert.equal(limiter.allow('+12025550101'), true);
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
  const recipient = async patientId => ({ recipient: patientId === '100001' ? '+12025550101' : null });
  const deliver = createWhatsAppNotificationWorker({ serviceApi: { consent, recipient }, sender });
  const event = { eventId: 'event-1', type: 'appointment.confirmed', patientId: '100001', appointmentId: 'appt-1' };
  assert.equal((await deliver(event)).status, 'DELIVERED');
  assert.equal((await deliver(event)).status, 'DELIVERED');
  assert.equal(sender.sent.size, 1);
  assert.equal((await deliver({ ...event, eventId: 'event-2', patientId: '100002' })).reason, 'NO_WHATSAPP_OPT_IN');
  assert.equal((await deliver({ ...event, eventId: 'event-3', type: 'appointment.cancelled' })).status, 'DELIVERED');
  assert.equal((await deliver({ ...event, eventId: 'event-4', type: 'report.delayed' })).status, 'DELIVERED');
  assert.equal((await deliver({ ...event, eventId: 'event-5', type: 'unsupported' })).reason, 'UNSUPPORTED_EVENT');
  assert.equal(sender.sent.get('event-3').messageId, 'mock-event-3');
  assert.equal(sender.sent.get('event-4').messageId, 'mock-event-4');
  const missingRecipient = createWhatsAppNotificationWorker({ serviceApi: { consent: async () => ({ whatsappOptIn: true }), recipient: async () => ({ recipient: null }) }, sender });
  assert.equal((await missingRecipient({ ...event, eventId: 'missing-recipient' })).reason, 'NO_RECIPIENT');
  assert.equal(sender.sent.has('missing-recipient'), false);
});

test('Meta WhatsApp sender builds a template request and returns message ID', async () => {
  let request;
  const sender = createMetaWhatsAppSender({ accessToken: 'token', phoneNumberId: 'phone', fetcher: async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.demo' }] }), { status: 200 });
  } });
  assert.deepEqual(await sender.sendTemplate({ idempotencyKey: 'event-1', recipient: '+12025550101', template: 'swagat_appointment_confirmed', parameters: ['15 Jan'] }), { status: 'SENT', messageId: 'wamid.demo' });
  assert.match(request.url, /graph\.facebook\.com\/v22\.0\/phone\/messages/);
  assert.equal(JSON.parse(request.options.body).template.name, 'swagat_appointment_confirmed');
  assert.equal(request.options.headers['x-idempotency-key'], 'event-1');
});

test('Meta webhook verification requires the signed raw body and challenge token', () => {
  const body = Buffer.from('{"entry":[]}');
  const signature = 'sha256=' + createHmac('sha256', 'secret').update(body).digest('hex');
  assert.equal(verifyMetaWebhookSignature(body, signature, 'secret'), true);
  assert.equal(verifyMetaWebhookSignature(body, signature, 'wrong'), false);
  assert.equal(verifyMetaWebhookChallenge({ mode: 'subscribe', token: 'verify', challenge: 'abc', expectedToken: 'verify' }), 'abc');
  assert.equal(verifyMetaWebhookChallenge({ mode: 'subscribe', token: 'wrong', challenge: 'abc', expectedToken: 'verify' }), null);
});

test('Meta webhook handler verifies, deduplicates, and acknowledges events', async () => {
  const { createHmac } = await import('node:crypto');
  const events = [];
  const handler = createMetaWebhookHandler({ verifyToken: 'verify', appSecret: 'secret', onEvent: async event => events.push(event) });
  const challengeResponse = await invokeWebhook(handler, { method: 'GET', url: '/webhook?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=abc' });
  assert.equal(challengeResponse.status, 200);
  assert.equal(challengeResponse.body, 'abc');
  const body = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: 'message-1' }] } }] }] });
  const signature = 'sha256=' + createHmac('sha256', 'secret').update(body).digest('hex');
  const first = await invokeWebhook(handler, { method: 'POST', url: '/webhook', body, headers: { 'x-hub-signature-256': signature } });
  const second = await invokeWebhook(handler, { method: 'POST', url: '/webhook', body, headers: { 'x-hub-signature-256': signature } });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(events.length, 1);
});

async function invokeWebhook(handler, { method, url, body = '', headers = {} }) {
  const request = {
    method, url, headers,
    async *[Symbol.asyncIterator]() { if (method === 'POST') yield Buffer.from(body); },
  };
  const response = await new Promise(resolve => handler(request, { writeHead(status) { this.status = status; return this; }, end(value = '') { resolve({ status: this.status, body: value }); } }));
  return response;
}

test('one appointment event reaches WhatsApp once and is safe to replay', async t => {
  const origin = await start(t, createMockApi());
  const request = api(origin);
  const token = await verify(request, '100001');
  const booked = await request('/appointments', { method: 'POST', token, key: 'cross-channel-1', body: booking('slot-1') });
  assert.equal(booked.status, 201);
  const sender = createMockWhatsAppSender();
  const serviceApi = {
    events: () => request('/notifications/events', { token: 'mock-service' }).then(result => result.data),
    consent: (patientId) => request('/notifications/consent/' + patientId, { token: 'mock-service' }).then(result => result.data),
    recipient: (patientId) => request('/notifications/recipient/' + patientId, { token: 'mock-service' }).then(result => result.data),
    recordDelivery: (eventId, status) => request('/notifications/deliveries', { method: 'POST', token: 'mock-service', body: { eventId, status } }),
  };
  const run = createNotificationRunner({ serviceApi, sender });
  assert.equal((await run()).filter(result => result.status === 'DELIVERED').length, 1);
  assert.equal((await run()).filter(result => result.status === 'DELIVERED').length, 1);
  assert.equal(sender.sent.size, 1);
});

test('mock consultation cancellation is confirmed, idempotent, and does not revive cancelled appointments', async t => {
  const request = api(await start(t, createMockApi({ clock: () => Date.parse('2030-01-01T00:00:00Z') })));
  const token = await verify(request, '100001');
  const other = await verify(request, '100002');
  const first = await request('/appointments', { method: 'POST', body: booking('slot-1'), token, key: 'book' });
  const path = '/appointments/' + first.data.appointmentId;
  assert.equal((await request('/appointments', { token })).data[0].slot.slotId, 'slot-1');
  const cancellation = { method: 'POST', body: { confirmedByPatient: true, expectedSlotId: 'slot-1' }, token, key: 'cancel' };
  assert.equal((await request(path + '/cancel', { ...cancellation, token: other })).status, 404);
  assert.equal((await request(path + '/cancel', { ...cancellation, body: { confirmedByPatient: false } })).status, 400);
  const cancelled = await request(path + '/cancel', cancellation);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'CANCELLED');
  assert.deepEqual(await request(path + '/cancel', cancellation), cancelled);
  assert.equal((await request(path + '/reschedule', { method: 'POST', body: booking('slot-2'), token, key: 'move' })).data.code, 'APPOINTMENT_CANCELLED');
  assert.equal((await request('/appointments', { method: 'POST', body: booking('slot-1'), token: other, key: 'new-booking' })).status, 201);
  assert.equal((await request('/notifications/events', { token: 'mock-service' })).data.filter(event => event.type === 'appointment.cancelled').length, 1);
});

test('mock notification routing suppresses obsolete confirmations and replays of delivered cancellations', async t => {
  const origin = await start(t, createMockApi());
  const request = api(origin);
  const token = await verify(request, '100001');
  const bookingResult = await request('/appointments', { method: 'POST', body: booking('slot-1'), token, key: 'notification-book' });
  await request('/appointments/' + bookingResult.data.appointmentId + '/cancel', { method: 'POST', token, key: 'notification-cancel', body: { confirmedByPatient: true } });
  const { createNotificationApi } = await import('../apps/web/client.mjs');
  const serviceApi = createNotificationApi({ baseUrl: origin + '/v1' });
  const sender = createMockWhatsAppSender();
  const run = createNotificationRunner({ serviceApi, sender });
  const result = await run();
  assert.equal(result[0].reason, 'STALE');
  assert.equal(result[1].status, 'DELIVERED');
  const replay = await run();
  assert.equal(replay[1].reason, 'ALREADY_HANDLED');
  assert.equal(sender.sent.size, 1);
});

 test('rolling mock availability uses current local dates and retains exclusive booking', async t => {
  let now = Date.parse('2026-12-26T00:00:00+05:30');
  const request = api(await start(t, createMockApi({ clock: () => now, rollingDates: true })));
  const choices = (await request('/slots?doctorId=DR001')).data;
  assert.ok(choices.length > 0);
  assert.ok(choices.every(slot => Date.parse(slot.startsAt) > now && slot.startsAt.slice(0, 10) <= '2027-01-08'));
  assert.ok(choices.some(slot => slot.startsAt.startsWith('2027-01-08')));
  assert.ok(choices.every(slot => slot.slotId.endsWith('@' + slot.startsAt.slice(0, 10))));
  assert.ok(choices.every(slot => !Object.hasOwn(slot, 'sourceSlot')));
  const token = await verify(request, '100001');
  const other = await verify(request, '100002');
  const body = booking(choices[0].slotId);
  const first = await request('/appointments', { method: 'POST', body, token, key: 'rolling-book' });
  assert.equal(first.status, 201);
  assert.deepEqual(await request('/appointments', { method: 'POST', body, token, key: 'rolling-book' }), first);
  assert.equal((await request('/appointments', { method: 'POST', body, token: other, key: 'different' })).status, 409);
  assert.ok(!(await request('/slots?doctorId=DR001')).data.some(slot => slot.slotId === choices[0].slotId));
  now = Date.parse('2026-12-29T00:00:00+05:30');
  const updated = (await request('/slots?doctorId=DR001')).data;
  assert.ok(updated.every(slot => Date.parse(slot.startsAt) > now && slot.startsAt.slice(0, 10) <= '2027-01-11'));
  assert.ok(updated.some(slot => slot.startsAt.startsWith('2027-01-11')));
  const retained = choices.filter(slot => Date.parse(slot.startsAt) > now && slot.slotId !== choices[0].slotId);
  assert.ok(retained.every(slot => updated.some(current => current.slotId === slot.slotId)));
  const history = (await request('/appointments', { token })).data;
  assert.equal(history[0].slot.startsAt, choices[0].startsAt);
});


test('patient-ID sign-in supports the local portal and rejects unknown or malformed IDs', async t => {
  const origin = await start(t, createMockApi());
  const request = api(origin);
  const preflight = await fetch(origin + '/v1/patient-sessions', { method: 'OPTIONS', headers: { origin: 'http://127.0.0.1:4173', 'access-control-request-method': 'POST' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4173');
  const session = await request('/patient-sessions', { method: 'POST', body: { patientId: '100001' } });
  assert.equal(session.status, 201);
  assert.equal(session.data.patientId, '100001');
  assert.ok(session.data.accessToken);
  assert.equal((await request('/patient-sessions', { method: 'POST', body: { patientId: '999999' } })).status, 404);
  assert.equal((await request('/patient-sessions', { method: 'POST', body: { patientId: 'wrong' } })).status, 400);
  assert.equal((await request('/verification/challenges', { method: 'POST', body: { patientId: '100001' } })).status, 404);
  assert.equal((await request('/appointments', { token: session.data.accessToken })).status, 200);
});
