import { createServer } from 'node:http';
import { parse } from 'node:querystring';
import { pathToFileURL } from 'node:url';
import { connectStreamTwiml } from './twiml.mjs';
import { createCallRateLimiter } from './rate-limit.mjs';

// Protocol fixture for developing the inbound carrier adapter on loopback.
export function createPhoneStub() {
  const limiter = createCallRateLimiter();
  return createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/twilio/inbound') {
      const caller = request.headers['x-demo-caller'] ?? request.socket.remoteAddress ?? 'unknown';
      if (!limiter.allow(caller)) {
        response.writeHead(429, { 'content-type': 'application/xml' });
        response.end('<Response><Say>Please try again later.</Say><Hangup/></Response>');
        return;
      }
      request.resume();
      response.writeHead(200, { 'content-type': 'application/xml', 'cache-control': 'no-store' });
      response.end(connectStreamTwiml({ websocketUrl: 'wss://voice.example.invalid/twilio/media' }));
      return;
    }
    response.writeHead(404).end();
  });
}

export async function createPhoneGreeting({ authToken, webhookUrl } = {}) {
  const url = URL.parse(webhookUrl ?? '');
  if (!authToken?.trim() || url?.protocol !== 'https:' || url.pathname !== '/twilio/inbound' ||
    url.search || url.hash || url.username || url.password) {
    throw new Error('Set TWILIO_AUTH_TOKEN and TWILIO_VOICE_WEBHOOK_URL (the public HTTPS /twilio/inbound URL).');
  }
  const { default: twilio } = await import('twilio');
  const limiter = createCallRateLimiter();

  return createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/twilio/inbound') {
      return response.writeHead(404).end();
    }
    const signature = request.headers['x-twilio-signature'];
    if (!signature) return response.writeHead(403).end();
    if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      return response.writeHead(415).end();
    }

    const chunks = [];
    let bytes = 0;
    try {
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > 16_384) return response.writeHead(413, { connection: 'close' }).end();
        chunks.push(chunk);
      }
    } catch {
      if (!response.destroyed) response.writeHead(400).end();
      return;
    }
    const fields = parse(Buffer.concat(chunks).toString('utf8'), '&', '=', { maxKeys: 0 });
    if (!twilio.validateRequest(authToken, signature, webhookUrl, fields)) {
      return response.writeHead(403).end();
    }

    const caller = typeof fields.From === 'string' ? fields.From : 'unknown';
    const reply = new twilio.twiml.VoiceResponse();
    if (limiter.allow(caller)) {
      reply.say('Hello! Welcome to Swagat.');
    } else {
      reply.say('Please try again later.');
    }
    reply.hangup();
    response.writeHead(200, { 'content-type': 'application/xml', 'cache-control': 'no-store' });
    response.end(reply.toString());
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PHONE_AGENT_PORT ?? 4101);
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const webhookUrl = process.env.TWILIO_VOICE_WEBHOOK_URL;
  const live = authToken !== undefined || webhookUrl !== undefined;
  const server = live ? await createPhoneGreeting({ authToken, webhookUrl }) : createPhoneStub();
  const mode = live ? 'Twilio greeting' : 'Twilio fixture';
  server.listen(port, '127.0.0.1', () => console.log(mode + ' on http://127.0.0.1:' + server.address().port));
}
