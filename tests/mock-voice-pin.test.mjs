import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockApi } from '../apps/api/server.mjs';
import { activeFixture } from '../apps/api/hospital/active-fixture.mjs';

const patientId = activeFixture.patients[0].patientId;
const secondPatientId = activeFixture.patients[1].patientId;

async function enroll(post, patientId, pin) {
  const reception = 'local-demo-reception-token';
  const verified = await post('/staff/voice-pin/verify-identity', reception, {
    patientId, dateOfBirth: activeFixture.patients.find(patient => patient.patientId === patientId).dateOfBirth,
    identityCheck: 'IN_PERSON_PHOTO_ID',
  });
  assert.equal(verified.status, 200);
  return post('/staff/voice-pin', reception, {patientId, pin, ...verified.data});
}

async function withServer(options, run) {
  const server = createMockApi(options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const post = async (path, token, body) => {
    const response = await fetch(base + path, { method: 'POST', headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  try { await run({ base, post }); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('local synthetic voice PINs require separate credentials and stay call-scoped', async () => {
  await withServer({ serviceToken: 'local-demo-service-token', receptionPinToken: 'local-demo-reception-token',
    pinAttempts: 2, pinCooldownSeconds: 60 }, async ({ base, post }) => {
    assert.equal((await post('/staff/voice-pin', 'local-demo-service-token', { patientId, pin: '123456' })).status, 403);
    assert.equal((await post('/staff/voice-pin', 'local-demo-reception-token', { patientId, pin: '123456' })).status, 400);
    assert.deepEqual((await enroll(post, patientId, '123456')).data, { ok: true });

    const opened = await post('/voice/calls', 'local-demo-service-token');
    assert.equal(opened.status, 201);
    const verified = await post('/voice/verify', 'local-demo-service-token', { callId: opened.data.callId, patientId, pin: '123456' });
    assert.equal(verified.status, 200);
    const noScope = await fetch(base + '/appointments', { headers: { authorization: `Bearer ${verified.data.accessToken}` } });
    assert.equal(noScope.status, 403);
    const scoped = await fetch(base + '/appointments', { headers: {
      authorization: `Bearer ${verified.data.accessToken}`, 'X-Swagat-Voice-Call': opened.data.callId,
    } });
    assert.equal(scoped.status, 200);
    const headers = {authorization: `Bearer ${verified.data.accessToken}`, 'X-Swagat-Voice-Call': opened.data.callId,
      'content-type':'application/json'};
    const summary = {stage:'date', doctorId:activeFixture.doctors[0].doctorId};
    assert.equal((await fetch(base + '/voice/memory', {method:'POST', headers, body:JSON.stringify(summary)})).status, 200);
    assert.deepEqual(await (await fetch(base + '/voice/memory', {headers})).json(), summary);
    assert.equal((await post('/voice/end', 'local-demo-service-token', { callId: opened.data.callId })).status, 200);
    const ended = await fetch(base + '/appointments', { headers: {
      authorization: `Bearer ${verified.data.accessToken}`, 'X-Swagat-Voice-Call': opened.data.callId,
    } });
    assert.equal(ended.status, 403);
    assert.equal((await fetch(base + '/voice/memory', {headers})).status, 403);
  });
});

test('local synthetic voice PIN attempts lock and reception reset clears the lock', async () => {
  await withServer({ serviceToken: 'local-demo-service-token', receptionPinToken: 'local-demo-reception-token',
    pinAttempts: 2, pinCooldownSeconds: 60 }, async ({ post }) => {
    assert.equal((await enroll(post, secondPatientId, '654321')).status, 200);
    const opened = await post('/voice/calls', 'local-demo-service-token');
    const body = { callId: opened.data.callId, patientId: secondPatientId, pin: '000000' };
    assert.equal((await post('/voice/verify', 'local-demo-service-token', body)).status, 401);
    assert.equal((await post('/voice/verify', 'local-demo-service-token', body)).status, 401);
    assert.equal((await post('/voice/verify', 'local-demo-service-token', { ...body, pin: '654321' })).status, 429);

    assert.equal((await enroll(post, secondPatientId, '654321')).status, 200);
    const retry = await post('/voice/calls', 'local-demo-service-token');
    assert.equal((await post('/voice/verify', 'local-demo-service-token', {
      callId: retry.data.callId, patientId: secondPatientId, pin: '654321',
    })).status, 200);
  });
});

test('one local call cannot verify the same PIN concurrently twice', async () => {
  await withServer({ serviceToken: 'local-demo-service-token', receptionPinToken: 'local-demo-reception-token' }, async ({ post }) => {
    assert.equal((await enroll(post, patientId, '123456')).status, 200);
    const opened = await post('/voice/calls', 'local-demo-service-token');
    const body = { callId: opened.data.callId, patientId, pin: '123456' };
    const results = await Promise.all([
      post('/voice/verify', 'local-demo-service-token', body),
      post('/voice/verify', 'local-demo-service-token', body),
    ]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  });
});

test('mock voice PIN mode is disabled until distinct local credentials are configured', async () => {
  await withServer({}, async ({ post }) => {
    const result = await post('/voice/calls', 'mock-service');
    assert.equal(result.status, 503);
    assert.equal(result.data.code, 'VOICE_DISABLED');
  });
});
