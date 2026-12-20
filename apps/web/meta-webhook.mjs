import { verifyMetaWebhookChallenge, verifyMetaWebhookSignature } from './meta-whatsapp.mjs';

export function createMetaWebhookHandler({ verifyToken, appSecret, onEvent = async () => {} } = {}) {
  const seen = new Set();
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
    for await (const chunk of request) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks);
    if (!verifyMetaWebhookSignature(rawBody, request.headers['x-hub-signature-256'], appSecret)) {
      response.writeHead(401).end('Invalid signature'); return;
    }
    let payload;
    try { payload = JSON.parse(rawBody); } catch { response.writeHead(400).end('Invalid JSON'); return; }
    const events = payload.entry?.flatMap(entry => entry.changes ?? []).map(change => change.value).filter(Boolean) ?? [];
    for (const event of events) {
      const id = event.messages?.[0]?.id ?? event.statuses?.[0]?.id;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      await onEvent(event);
    }
    response.writeHead(200, { 'content-type': 'text/plain' }).end('EVENT_RECEIVED');
  };
}
