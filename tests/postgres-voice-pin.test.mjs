import './support/legacy-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { postgresEnvironment } from './support/postgres-environment.mjs';

test('voice PIN verification is private, rate limited, call scoped and revocable', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const { db, start } = await postgresEnvironment(t);
  const service = 'voice-test-agent-secret';
  const reception = 'voice-test-reception-secret';
  const { request } = await start({serviceToken: service, receptionPinToken: reception});
  const post = (path, token, body) => request(path, {method: 'POST', token, body});
  const patientId = '100001';
  const pin = '817426';
  assert.equal((await post('/patient-sessions', undefined, {patientId})).status, 404);
  assert.equal((await post('/staff/voice-pin', 'mock-reception', {patientId, pin})).status, 403);
  assert.deepEqual((await post('/staff/voice-pin', reception, {patientId, pin})).data, {ok: true});
  const {rows: [stored]} = await db.query('SELECT salt, verifier FROM swagat_voice_pins WHERE patient_id = $1', [patientId]);
  assert.equal(stored.salt.length, 32);
  assert.equal(stored.verifier.length, 128);
  const open = async () => (await post('/voice/calls', service)).data.callId;
  const callId = await open();
  assert.equal((await post('/voice/verify', service, {callId, patientId})).status, 400);
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal((await post('/voice/verify', service, {callId, patientId, pin: '000000'})).status, 401);
  }
  const other = await open();
  assert.equal((await post('/voice/verify', service, {callId: other, patientId, pin})).status, 429);
  await db.query("UPDATE swagat_voice_pins SET locked_until = now() - interval '1 second'");
  const verified = await post('/voice/verify', service, {callId, patientId, pin});
  assert.equal(verified.status, 200);
  const token = verified.data.accessToken;
  assert.equal((await request('/appointments', {token})).status, 403);
  assert.equal((await request('/appointments', {token, voiceCall: other})).status, 403);
  assert.equal((await request('/appointments', {token, voiceCall: callId})).status, 200);
  assert.equal((await post('/voice/end', service, {callId})).status, 200);
  assert.equal((await request('/appointments', {token, voiceCall: callId})).status, 403);
  await db.query("UPDATE swagat_voice_calls SET expires_at = now() - interval '1 second' WHERE call_id = $1", [other]);
  assert.equal((await post('/voice/verify', service, {callId: other, patientId, pin})).status, 401);
  const challenge = (await post('/verification/challenges', undefined, {patientId})).data;
  const portal = (await post('/verification/confirm', undefined, {...challenge, code: '123456'})).data;
  assert.equal((await request('/appointments', {token: portal.accessToken})).status, 200);
});
