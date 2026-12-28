import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createBrowserVoice } from '../apps/web/browser-voice.mjs';

const origin = new URL('https://swagat.example.test');
const secret = 'fictional-browser-voice-service-secret';
const env = { SWAGAT_BROWSER_CALLS_ENABLED: 'true', SWAGAT_BROWSER_VOICE_SECRET: secret,
  SWAGAT_BROWSER_VOICE_WSS: 'wss://voice.example.test/conversation' };
const actor = (id, role = 'patient') => ({
  token: 'fictional-account-' + id, csrfToken: 'fictional-csrf-' + id,
  user: { id, role, patientId: role === 'patient' ? id : null },
});
const alice = actor('100001');
const bob = actor('100002');
const nurse = actor('nurse', 'triage');
const supervisor = actor('supervisor', 'supervisor');

function fixture(t, settings = env) {
  const sessions = new Map([alice, bob, nurse, supervisor].map(user => [user.token, user]));
  const voice = createBrowserVoice({
    env: settings, origin, apiOrigin: 'http://127.0.0.1:10', serviceToken: 'fake-api-service',
    accounts: { context: async token => sessions.get(token), limit: async () => {} },
    readJson: async request => request.body, json: (_, status, body) => ({ status, body }),
  });
  t.after(() => voice.shutdown());
  const request = (action, body, session = alice, override = {}) => voice.handle(
    '/browser-voice/' + action,
    { method: 'POST', body, headers: { origin: origin.origin,
      'x-csrf-token': session?.csrfToken, 'x-swagat-voice-key': secret, ...override } }, {}, session,
  );
  return { request, sessions };
}

test('deployed browser calls default to disabled', async t => {
  const { request } = fixture(t, {});
  await assert.rejects(request('start', { callId: randomUUID() }), { status: 503 });
});

test('call start enforces account role, same-origin CSRF, and one active call', async t => {
  const { request } = fixture(t);
  const callId = randomUUID();
  await assert.rejects(request('start', { callId }, null), { status: 401 });
  for (const staff of [nurse, supervisor]) {
    await assert.rejects(request('start', { callId }, staff), { status: 403 });
  }
  await assert.rejects(request('start', { callId }, alice, { origin: 'https://elsewhere.test' }), { status: 403 });
  await assert.rejects(request('start', { callId }, alice, { 'x-csrf-token': 'wrong' }), { status: 403 });
  const { body } = await request('start', { callId, patientId: bob.user.patientId });
  assert.equal(body.url, 'wss://voice.example.test/conversation?stream=1');
  assert.match(body.ticket, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual((await request('start', { callId })).body, body);
  await assert.rejects(request('start', { callId: randomUUID() }), { status: 409 });
  await assert.rejects(request('end', { callId }, bob), { status: 404 });
  await assert.rejects(request('internal/claim', { ticket: body.ticket }, null, { 'x-swagat-voice-key': 'wrong' }), { status: 403 });
  const claimed = await request('internal/claim', { ticket: body.ticket }, null);
  assert.notEqual(claimed.body.callId, callId);
  await assert.rejects(request('internal/claim', { ticket: body.ticket }, null), { status: 403 });
  assert.equal((await request('end', { callId })).status, 200);
  assert.equal((await request('end', { callId })).status, 200);
  await assert.rejects(request('internal/lease', { callId: claimed.body.callId }, null), { status: 403 });
});

test('leased calls scope private API to the owning patient and stop working after logout', async t => {
  const { request, sessions } = fixture(t);
  const { body: started } = await request('start', { callId: randomUUID() });
  const { body: claimed } = await request('internal/claim', { ticket: started.ticket }, null);
  const callId = claimed.callId;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, 'http://127.0.0.1:10/v1/appointments');
    assert.equal(options.headers.Authorization, 'Bearer ' + alice.token);
    return Response.json([]);
  });
  const payload = { callId, method: 'GET', path: '/appointments', patientId: bob.user.patientId };
  assert.deepEqual((await request('internal/api', payload, null)).body, []);
  await assert.rejects(request('internal/api', {...payload, path: '/patients'}, null), { status: 403 });
  sessions.delete(alice.token);
  await assert.rejects(request('internal/api', payload, null), { status: 403 });
  await assert.rejects(request('internal/lease', { callId }, null), { status: 403 });
  assert.equal(globalThis.fetch.mock.callCount(), 1);
  assert.equal((await request('internal/release', { callId }, null)).status, 200);
});

test('an unused browser ticket expires before it can claim a call', async t => {
  const { request } = fixture(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { body } = await request('start', { callId: randomUUID() });
  now += 30_001;
  await assert.rejects(request('internal/claim', { ticket: body.ticket }, null), { status: 403 });
});
