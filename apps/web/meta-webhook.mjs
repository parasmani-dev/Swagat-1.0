import { verifyMetaWebhookChallenge, verifyMetaWebhookSignature } from './meta-whatsapp.mjs';

const maxBodyBytes = 3 * 1024 * 1024;
const maxSeenEvents = 10_000;

export function createMetaWebhookHandler({ verifyToken, appSecret, onEvent = async () => {} } = {}) {
  const seen = new Set();
  return async function handle(request, response) {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method === 'GET') {
      const challenge = verifyMetaWebhookChallenge({
        mode: url.searchParams.get('hub.mode'), token: url.searchParams.get('hub.verify_token'),
        challenge: url.searchParams.get('hub.challenge'), expectedToken: verifyToken,
      });
      if (!challenge) { response.writeHead(403).end('Forbidden'); return; }
      response.writeHead(200, { 'content-type': 'text/plain' }).end(challenge); return;
    }
    if (request.method !== 'POST') { response.writeHead(405).end(); return; }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request.iterator ? request.iterator({ destroyOnReturn: false }) : request) {
      bytes += chunk.length;
      if (bytes > maxBodyBytes) {
        response.writeHead(413, { connection: 'close' }).end('Payload too large');
        return;
      }
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks);
    if (!verifyMetaWebhookSignature(rawBody, request.headers['x-hub-signature-256'], appSecret)) {
      response.writeHead(401).end('Invalid signature'); return;
    }
    let payload;
    try { payload = JSON.parse(rawBody); } catch { response.writeHead(400).end('Invalid JSON'); return; }
    const events = payload?.entry?.flatMap(entry => entry.changes ?? []).map(change => change.value).filter(Boolean) ?? [];
    for (const event of events) {
      const keys = new Set();
      const isNew = (item, key) => {
        if (!item?.id) return true;
        if (seen.has(key) || keys.has(key)) return false;
        keys.add(key);
        return true;
      };
      const messages = event.messages?.filter(item => isNew(item, `message:${item?.id}`));
      const statuses = event.statuses?.filter(item => isNew(item, `status:${item?.id}:${item?.status}`));
      if ((event.messages?.length || event.statuses?.length) && !messages?.length && !statuses?.length) continue;
      await onEvent({ ...event, ...(messages && { messages }), ...(statuses && { statuses }) });
      for (const key of keys) seen.add(key);
      while (seen.size > maxSeenEvents) seen.delete(seen.values().next().value);
    }
    response.writeHead(200, { 'content-type': 'text/plain' }).end('EVENT_RECEIVED');
  };
}
