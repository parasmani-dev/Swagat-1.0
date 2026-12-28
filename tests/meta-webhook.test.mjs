import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createMetaWebhookServer, META_WEBHOOK_PATH } from '../apps/web/meta-webhook-server.mjs';

test('WhatsApp listener verifies Meta and isolates the webhook from other routes', async t => {
  const events = [];
  const appSecret = 'fixture-app-secret';
  const server = createMetaWebhookServer({ verifyToken: 'fixture-token', appSecret, onEvent: event => events.push(event) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const endpoint = origin + META_WEBHOOK_PATH;

  assert.equal((await fetch(origin + '/staff/cases')).status, 404);
  assert.equal((await fetch(endpoint, { method: 'PUT' })).status, 405);
  const challenge = await fetch(endpoint + '?hub.mode=subscribe&hub.verify_token=fixture-token&hub.challenge=12345');
  assert.equal(challenge.status, 200);
  assert.equal(await challenge.text(), '12345');
  assert.equal((await fetch(endpoint + '?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345')).status, 403);

  const post = (body, signatureBody = body) => fetch(endpoint, {
    method: 'POST', body, headers: { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', appSecret).update(signatureBody).digest('hex') },
  });
  const payload = status => JSON.stringify({ entry: [{ changes: [{ value: {
    messages: [{ id: 'incoming-1' }, { id: 'incoming-2' }],
    statuses: [{ id: 'outbound-1', status }],
  } }] }] });
  const sent = payload('sent');
  const delivered = payload('delivered');
  assert.equal((await fetch(endpoint, { method: 'POST', body: sent })).status, 401);
  assert.equal((await post(delivered, sent)).status, 401);
  assert.equal((await post('{')).status, 400);
  assert.equal((await post('x'.repeat(1024 * 1024 + 1))).status, 413);
  for (const body of [sent, sent, delivered]) {
    const response = await post(body);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'EVENT_RECEIVED');
  }
  assert.deepEqual(events.flatMap(event => event.messages.map(message => message.id)), ['incoming-1', 'incoming-2']);
  assert.deepEqual(events.flatMap(event => event.statuses.map(status => status.status)), ['sent', 'delivered']);
});
