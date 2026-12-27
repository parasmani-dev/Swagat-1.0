import { verifyMetaWebhookChallenge, verifyMetaWebhookSignature } from './meta-whatsapp.mjs';

export function createMetaWebhookHandler({ verifyToken, appSecret, onEvent = async () => {} } = {}) {
  const completed = new Set();
  const pending = new Map();
  async function deliver(key, event) {
    if (key && completed.has(key)) return;
    if (key && pending.has(key)) return pending.get(key);
    const delivery = Promise.resolve().then(() => onEvent(event));
    if (!key) return delivery;
    pending.set(key, delivery);
    try {
      await delivery;
      completed.add(key);
      if (completed.size > 10000) completed.delete(completed.values().next().value);
    } finally {
      pending.delete(key);
    }
  }
  return async function handle(request, response) {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method === 'GET') {
      const challenge = verifyMetaWebhookChallenge({
        mode: url.searchParams.get('hub.mode'), token: url.searchParams.get('hub.verify_token'),
        challenge: url.searchParams.get('hub.challenge'), expectedToken: verifyToken,
      });
      if (challenge === null) { response.writeHead(403).end('Forbidden'); return; }
      response.writeHead(200, { 'content-type': 'text/plain' }).end(challenge); return;
    }
    if (request.method !== 'POST') { response.writeHead(405).end(); return; }
    const chunks = [];
    let size = 0;
    // Keep the socket open long enough to send 413, then close it without draining the upload.
    const body = request.iterator?.({ destroyOnReturn: false }) ?? request;
    for await (const chunk of body) {
      size += chunk.length;
      if (size > 1024 * 1024) {
        response.writeHead(413, { Connection: 'close' }).end();
        return;
      }
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks, size);
    if (!verifyMetaWebhookSignature(rawBody, request.headers['x-hub-signature-256'], appSecret)) {
      response.writeHead(401).end('Invalid signature'); return;
    }
    let payload;
    try { payload = JSON.parse(rawBody); } catch { response.writeHead(400).end('Invalid JSON'); return; }
    const array = value => Array.isArray(value) ? value : [];
    try {
      for (const entry of array(payload?.entry)) {
        for (const change of array(entry?.changes)) {
          const event = change?.value;
          if (!event) continue;
          const phone = event.metadata?.phone_number_id ?? '';
          for (const message of array(event.messages)) {
            if (typeof message?.id !== 'string' || !message.id || message.id.length > 512) continue;
            await deliver(JSON.stringify([phone, 'message', message.id]), { ...event, messages: [message], statuses: [] });
          }
          for (const status of array(event.statuses)) {
            if (typeof status?.id !== 'string' || !status.id || status.id.length > 512 || typeof status.status !== 'string') continue;
            await deliver(JSON.stringify([phone, 'status', status.id, status.status]), { ...event, messages: [], statuses: [status] });
          }
        }
      }
    } catch {
      response.writeHead(503).end('Webhook processing failed');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain' }).end('EVENT_RECEIVED');
  };
}
