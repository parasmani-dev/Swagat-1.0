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

test('voice summaries survive API restart, remain patient-scoped and expire', {skip: !process.env.TEST_DATABASE_URL}, async t => {
  const {db, start} = await postgresEnvironment(t);
  const options = {serviceToken: 'test-agent-memory', receptionPinToken: 'test-reception-memory'};
  let {request} = await start(options);
  const post = (path, token, body) => request(path, {method:'POST', token, body});
  async function verify(patientId, enroll = false) {
    const pin = '839241';
    if (enroll) assert.equal((await post('/staff/voice-pin', options.receptionPinToken, {patientId, pin})).status, 200);
    const {callId} = (await post('/voice/calls', options.serviceToken)).data;
    const {accessToken} = (await post('/voice/verify', options.serviceToken, {callId, patientId, pin})).data;
    return {token: accessToken, voiceCall: callId};
  }
  const first = await verify('100001', true);
  const other = await verify('100002', true);
  const get = auth => request('/voice/memory', auth);
  const save = (auth, body) => request('/voice/memory', {...auth, method:'POST', body});
  const session = (await post('/verification/challenges', undefined, {patientId:'100001'})).data;
  const portal = (await post('/verification/confirm', undefined, {...session, code:'123456'})).data;
  assert.equal((await get({token:portal.accessToken})).status, 403);
  assert.equal((await get({...first,voiceCall:other.voiceCall})).status, 403);
  for (const payload of [{pin:'839241'}, {patientId:'100002'}, {transcript:'private'}, {doctorId:'unknown'}, {time:'25:99'}]) {
    assert.equal((await save(first, {stage:'date', ...payload})).status, 400);
  }
  const booked = await request('/appointments', {...first, method:'POST', key:'memory-1', body:{slotId:'slot-1', confirmedByPatient:true}});
  assert.equal(booked.status, 201);
  const confirmed = {stage:'done', bookedSlot:'slot-1'};
  assert.equal((await save(other, confirmed)).status, 400);
  assert.equal((await save(first, confirmed)).status, 200);
  const draft = {stage:'confirm', doctorId:'DR001', day:'2030-01-15', time:'09:30'};
  assert.equal((await save(first, draft)).status, 200);
  assert.deepEqual((await get(other)).data, {});
  await post('/voice/end', options.serviceToken, {callId:first.voiceCall});
  assert.equal((await get(first)).status, 403);
  request = (await start(options)).request;
  const again = await verify('100001');
  assert.deepEqual((await get(again)).data, {...draft, bookedSlot:'slot-1'});
  await db.query("UPDATE swagat_voice_memory SET expires_at=now()-interval '1 minute'");
  assert.deepEqual((await get(again)).data, {});
});
