import assert from 'node:assert/strict';
import { test } from 'node:test';
import { postgresEnvironment } from './support/postgres-environment.mjs';

async function verify(request, patientId) {
  const challenge = await request('/verification/challenges', { method: 'POST', body: { patientId } });
  const session = await request('/verification/confirm', { method: 'POST', body: { challengeId: challenge.data.challengeId, code: '123456' } });
  assert.equal(session.status, 200);
  return session.data.accessToken;
}

test('two patients concurrently rescheduling existing reviews compete for one replacement slot', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const { start } = await postgresEnvironment(t);
  const apis = [(await start()).request, (await start()).request];
  const tokens = await Promise.all(apis.map((api, i) => verify(api, String(100001 + i))));
  const paths = ['/diagnostic-orders/order-scan-1', '/diagnostic-orders/order-scan-2'];
  const original = await Promise.all(apis.map((api, i) => api(paths[i] + '/book', { method: 'POST', token: tokens[i], key: 'initial', body: {
    scanSlotId: `scan-${i + 1}`, reviewSlotId: `review-${i + 1}`, expectedReadyAt: '2030-01-15T11:00:00+05:30', confirmedByPatient: true,
  } })));
  assert.deepEqual(original.map(result => result.status), [201, 201]);
  const move = { slotId: 'review-3', confirmedByPatient: true };
  const results = await Promise.all(apis.map((api, i) => api(paths[i] + '/review/reschedule', { method: 'POST', token: tokens[i], key: 'competing-reschedule', body: move })));
  assert.deepEqual(results.map(result => result.status).sort(), [200,409]);
  const winner = results.findIndex(result => result.status === 200);
  const loser = 1 - winner;
  assert.equal(results[loser].data.code, 'SLOT_UNAVAILABLE');
  const current = await Promise.all(apis.map((api, i) => api(paths[i], { token: tokens[i] })));
  assert.deepEqual(current[winner].data.scan, original[winner].data.scan);
  assert.equal(current[winner].data.review.appointmentId, original[winner].data.review.appointmentId);
  assert.equal(current[winner].data.review.slotId, 'review-3');
  assert.deepEqual(current[loser].data, original[loser].data);
  const replay = await apis[loser](paths[winner] + '/review/reschedule', { method: 'POST', token: tokens[winner], key: 'competing-reschedule', body: move });
  assert.deepEqual(replay.data, results[winner].data);
  const feed = (await apis[0]('/notifications/events', { token: 'mock-service' })).data;
  assert.equal(feed.filter(event => event.type === 'appointment.rescheduled').length, 1);
  assert.equal(feed.find(event => event.type === 'appointment.rescheduled').appointmentId, original[winner].data.review.appointmentId);
  t.diagnostic(`Concurrent review rescheduling: ${results.map(result => result.status).join(' / ')}; one replacement secured; losing review and both scans retained; one rescheduling event; winner retry stable.`);
});
