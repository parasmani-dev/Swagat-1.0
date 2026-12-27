import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createMetaWhatsAppSender } from '../apps/web/meta-whatsapp.mjs';
import { createWhatsAppReplies } from '../apps/web/whatsapp-replies.mjs';
import { createWebServer } from '../apps/web/server.mjs';

test('web webhook checks signatures, handles each message and retries a failed reply', async t => {
  const attempts = [];
  const sender = createMetaWhatsAppSender({
    accessToken: 'fixture', phoneNumberId: '123',
    fetcher: async (url, { body }) => {
      assert.match(url, /\/123\/messages$/);
      attempts.push(JSON.parse(body));
      if (attempts.length === 2) return new Response('{}', { status: 502 });
      return Response.json({ messages: [{ id: 'sent-' + attempts.length }] });
    },
  });
  const whatsappWebhook = createWhatsAppReplies({
    verifyToken: 'verify', appSecret: 'secret', phoneNumberId: '123',
    portalUrl: 'https://portal.example/', sender,
  });
  const server = createWebServer({ whatsappWebhook }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/webhooks/whatsapp';
  const challenge = await fetch(url + '?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=ready');
  assert.equal(await challenge.text(), 'ready');
  const message = (id, body) => ({ id, from: '12025550190', type: 'text', text: { body } });
  const batch = (phone, messages) => JSON.stringify({ entry: [{ changes: [{
    value: { metadata: { phone_number_id: phone }, messages },
  }] }] });
  const post = (body, secret = 'secret') => fetch(url, {
    method: 'POST', body, headers: {
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
    },
  });
  const body = batch('123', [message('a', 'hello'), message('b', 'report delay'), message('c', 'STOP')]);
  assert.equal((await post(body, 'wrong')).status, 401);
  assert.equal((await post(batch('999', [message('a', 'hello')]))).status, 200);
  assert.equal(attempts.length, 0);
  assert.equal((await post(body)).status, 503);
  const retries = await Promise.all([post(body), post(body)]);
  assert.deepEqual(retries.map(response => response.status), [200, 200]);
  assert.equal(attempts.length, 3);
  assert.match(attempts[0].text.body, /Swagat Care Hospital/);
  assert.match(attempts[2].text.body, /sign in.*https:\/\/portal.example/);
  assert.equal(attempts[2].to, '12025550190');
  assert.equal((await post('x'.repeat(1024 * 1024 + 1))).status, 413);
});
