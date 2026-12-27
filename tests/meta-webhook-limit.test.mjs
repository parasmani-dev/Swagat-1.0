import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createMetaWebhookHandler } from '../apps/web/meta-webhook.mjs';

test('webhook rejects an oversized upload before the client finishes sending', async t => {
  const server = createServer(createMetaWebhookHandler());
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const result = await new Promise((resolve, reject) => {
    const upload = request({
      host: '127.0.0.1', port: server.address().port, method: 'POST',
      headers: { 'Content-Length': 2 * 1024 * 1024 },
      signal: AbortSignal.timeout(3000),
    }, response => {
      response.resume();
      response.on('error', reject);
      response.on('end', () => resolve(response.statusCode));
    });
    upload.on('error', reject);
    upload.write(Buffer.alloc(1024 * 1024 + 1));
  });
  assert.equal(result, 413);
});
