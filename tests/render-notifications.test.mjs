import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { startRenderService } from '../apps/web/render-server.mjs';
import { createNotificationApi } from '../apps/web/client.mjs';
import { postgresEnvironment } from './support/postgres-environment.mjs';

async function verify(api, patientId) {
  const challenge = await api('/verification/challenges', { method: 'POST', body: { patientId } });
  const session = await api('/verification/confirm', {
    method: 'POST', body: { challengeId: challenge.data.challengeId, code: '123456' },
  });
  assert.equal(session.status, 200);
  return session.data.accessToken;
}

test('Render runtime recovers both pending event streams and protects the public listener', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const { db, start } = await postgresEnvironment(t);
  const { origin, request } = await start();
  const service = createNotificationApi({ baseUrl: origin + '/v1' });
  assert.deepEqual(await service.pendingEvents('appointments'), []);
  assert.deepEqual(await service.pendingEvents('reports'), []);

  const one = await verify(request, '100001');
  const two = await verify(request, '100002');
  const appointment = await request('/appointments', {
    method: 'POST', token: one, key: 'render-book', body: { slotId: 'slot-1', confirmedByPatient: true },
  });
  assert.equal(appointment.status, 201);
  const confirmed = (await service.pendingEvents('appointments'))[0];
  assert.equal(confirmed.type, 'appointment.confirmed');
  const cancellation = await request('/appointments/' + appointment.data.appointmentId + '/cancel', {
    method: 'POST', token: one, key: 'render-cancel', body: { confirmedByPatient: true },
  });
  assert.equal(cancellation.status, 200);
  const [cancelled] = await service.pendingEvents('appointments');
  assert.equal(cancelled.type, 'appointment.cancelled');
  assert.notEqual(cancelled.eventId, confirmed.eventId);
  assert.equal((await service.claimAppointmentNotification(cancelled.eventId)).channel, 'WHATSAPP');
  assert.deepEqual(await service.pendingEvents('appointments'), []);
  await db.query("UPDATE swagat_appointment_notification_claims SET claim_until = now() - interval '1 second' WHERE event_id = $1", [cancelled.eventId]);

  const orderPath = '/diagnostic-orders/order-scan-2';
  const booked = await request(orderPath + '/book', {
    method: 'POST', token: two, key: 'render-diagnostic',
    body: { scanSlotId: 'scan-2', reviewSlotId: 'review-1', expectedReadyAt: '2030-01-15T11:00:00+05:30', confirmedByPatient: true },
  });
  assert.equal(booked.status, 201);
  assert.deepEqual((await service.pendingEvents('appointments')).map(event => event.eventId), [cancelled.eventId]);
  // Keep the diagnostic booking opted out until after its appointment events are handled.
  for (const event of (await service.events()).filter(item => item.patientId === '100002' && item.type === 'appointment.confirmed')) {
    await service.recordDelivery(event.eventId, 'DELIVERED');
  }
  assert.equal((await request('/notifications/preferences', {
    method: 'PATCH', token: two, body: { whatsappOptIn: true, smsOptIn: false },
  })).status, 200);
  const report = await request(orderPath + '/report', {
    method: 'POST', token: 'mock-service', body: { status: 'DELAYED', expectedReadyAt: '2030-01-15T14:00:00+05:30' },
  });
  assert.equal(report.status, 200);
  const [delay] = await service.pendingEvents('reports');
  assert.equal(delay.type, 'report.delayed');

  const secret = 'fixture-meta-secret';
  const password = 'fixture-demo-password-longer-than-24';
  const serviceToken = 'fixture-service-token-longer-than-24';
  const env = { SWAGAT_NOTIFICATION_MODE: 'meta', SWAGAT_DEMO_PASSWORD: password, SWAGAT_SERVICE_TOKEN: serviceToken,
    META_APP_SECRET: secret, META_WEBHOOK_VERIFY_TOKEN: 'fixture-challenge', PORT: '0' };
  const sends = [];
  const sender = { tracksMetaDelivery: true, async sendTemplate({ template }) {
    sends.push(template);
    return { status: 'SENT', messageId: 'fixture-' + template };
  } };
  const runtime = await startRenderService({ env, pool: db, sender });
  try {
    const web = 'http://127.0.0.1:' + runtime.server.address().port;
    assert.equal(runtime.server.address().address, '0.0.0.0');
    assert.equal((await fetch(web + '/health')).status, 200);
    assert.equal((await fetch(web + '/')).status, 401);
    const page = await fetch(web + '/', { headers: { authorization: 'Basic ' + Buffer.from('demo:' + password).toString('base64') } });
    assert.equal(page.status, 200);
    const cookie = page.headers.get('set-cookie').split(';')[0];
    assert.match(await page.text(), /Swagat — A warmer welcome to care/);
    assert.equal((await fetch(web + '/v1/notifications/events/pending?kind=reports', {
      headers: { cookie, authorization: 'Bearer ' + serviceToken },
    })).status, 404);
    assert.equal((await fetch(web + '/v1/appointments', { headers: { cookie } })).status, 401);
    assert.equal((await fetch(web + '/v1/appointments', { headers: { cookie, authorization: 'Bearer ' + one } })).status, 200);
    const hook = web + '/webhooks/whatsapp';
    const challenge = await fetch(hook + '?hub.mode=subscribe&hub.verify_token=fixture-challenge&hub.challenge=123');
    assert.equal(challenge.status, 200);
    assert.equal(await challenge.text(), '123');

    for (let attempt = 0; attempt < 40; attempt++) {
      const { rowCount } = await db.query('SELECT 1 FROM swagat_meta_whatsapp_deliveries WHERE event_id IS NOT NULL');
      if (rowCount === 2) break;
      await wait(100);
    }
    const read = JSON.stringify({ entry: [{ changes: [{ value: {
      statuses: [{ id: 'fixture-swagat_report_delayed', status: 'read' }],
    } }] }] });
    const signed = 'sha256=' + createHmac('sha256', secret).update(read).digest('hex');
    assert.equal((await fetch(hook, { method: 'POST', body: read })).status, 401);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await fetch(hook, { method: 'POST', body: read, headers: { 'X-Hub-Signature-256': signed } })).status, 200);
    }
    await service.recordMetaStatus('fixture-swagat_report_delayed', 'SENT');
    const { rows } = await db.query('SELECT event_id, status FROM swagat_meta_whatsapp_deliveries ORDER BY message_id');
    assert.deepEqual(rows, [{ event_id: cancelled.eventId, status: 'SENT' }, { event_id: delay.eventId, status: 'READ' }]);
    assert.deepEqual([...sends].sort(), ['swagat_appointment_cancelled', 'swagat_report_delayed']);
    assert.deepEqual(await service.pendingEvents('appointments'), []);
    assert.deepEqual(await service.pendingEvents('reports'), []);
  } finally {
    await runtime.stop();
  }
  const restarted = await startRenderService({ env, pool: db, sender });
  try {
    await wait(250);
    assert.equal(sends.length, 2);
  } finally {
    await restarted.stop();
  }
});
