import assert from 'node:assert/strict';
import { test } from 'node:test';
import { careServer } from './support/care-test-client.mjs';
import { postgresEnvironment } from './support/postgres-environment.mjs';

const connectionString = process.env.TEST_DATABASE_URL;

test('a scan uses the latest suitable slot and preserves the existing consultation', { skip: !connectionString }, async t => {
  const cleanup = [];
  const scope = { after: callback => cleanup.push(callback) };
  t.after(async () => {
    for (const callback of cleanup.reverse()) await callback();
  });
  const { name } = await postgresEnvironment(scope);
  const url = new URL(connectionString);
  url.searchParams.set('options', '-c search_path=' + name);
  const { request } = await careServer(scope, url.toString());
  async function signIn(patientId) {
    const { data } = await request('/verification/challenges', { method: 'POST', body: { patientId } });
    const session = await request('/verification/confirm', { method: 'POST', body: { challengeId: data.challengeId, code: '123456' } });
    return session.data.accessToken;
  }
  const token = await signIn('200001');
  const other = await signIn('200002');
  const path = '/diagnostic-orders/CARE-SCAN-ORDER-1';
  const book = (url, body, key, actor = token) => request(url, { method: 'POST', token: actor, body, key });
  const consultation = (await book('/appointments', { slotId: 'DOC-001-2026-12-28-1230', confirmedByPatient: true }, 'doctor')).data;
  const options = path + '/visit-options?appointmentId=' + consultation.appointmentId;
  const choices = (await request(options, { token })).data;
  assert.ok(choices.length);
  for (const choice of choices) {
    assert.equal(Date.parse(choice.expectedReadyAt) - Date.parse(choice.scan.endsAt), 120 * 60000);
    assert.ok(Date.parse(choice.review.startsAt) - Date.parse(choice.expectedReadyAt) >= 30 * 60000);
  }
  const choice = choices[0];
  const body = { scanSlotId: choice.scan.slotId, reviewSlotId: choice.review.slotId,
    existingAppointmentId: consultation.appointmentId, expectedReadyAt: choice.expectedReadyAt, confirmedByPatient: true };
  const result = await book(path + '/book', body, 'link');
  assert.equal(result.status, 201);
  assert.deepEqual(result.data.review, consultation);
});
