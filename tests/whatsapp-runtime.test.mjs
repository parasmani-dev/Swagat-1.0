import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createApplicationWhatsApp } from '../apps/web/whatsapp-runtime.mjs';

test('account application WhatsApp runtime receives signed messages, records statuses and runs both workers', async t => {
  const replies = [], statuses = [], polls = [];
  const runtime = createApplicationWhatsApp({
    env: { SWAGAT_NOTIFICATION_MODE: 'meta', META_WEBHOOK_VERIFY_TOKEN: 'verify', META_APP_SECRET: 'secret', META_WHATSAPP_PHONE_NUMBER_ID: '123', APP_ORIGIN: 'https://hospital.example' },
    serviceApi: { async pendingEvents(kind) { polls.push(kind); return []; }, async recordMetaStatus(...args) { statuses.push(args); } },
    sender: { async sendText(message) { replies.push(message); return { messageId: 'outbound' }; } },
  });
  const server = createServer(runtime.webhook).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await runtime.stop(); await new Promise(resolve => server.close(resolve)); });
  const url = 'http://127.0.0.1:' + server.address().port + '/webhooks/whatsapp';
  const verify = await fetch(url + '?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=ready');
  assert.equal(await verify.text(), 'ready');
  const payload = JSON.stringify({ entry: [{ changes: [{ value: {
    metadata: { phone_number_id: '123' },
    messages: [{ id: 'inbound', from: '12025550190', type: 'text', text: { body: 'book' } }],
    statuses: [{ id: 'outbound', status: 'delivered' }],
  } }] }] });
  const post = signature => fetch(url, { method: 'POST', body: payload, headers: { 'x-hub-signature-256': signature } });
  assert.equal((await post('sha256=' + '0'.repeat(64))).status, 401);
  const signature = 'sha256=' + createHmac('sha256', 'secret').update(payload).digest('hex');
  assert.equal((await post(signature)).status, 200);
  assert.equal((await post(signature)).status, 200);
  assert.equal(replies.length, 1);
  assert.match(replies[0].text, /https:\/\/hospital.example/);
  assert.deepEqual(statuses, [['outbound', 'SENT'], ['outbound', 'DELIVERED']]);
  runtime.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(polls.sort(), ['appointments', 'reports']);
});

test('WhatsApp remains disabled unless explicitly configured for Meta', () => {
  assert.equal(createApplicationWhatsApp({ env: {} }), null);
});
