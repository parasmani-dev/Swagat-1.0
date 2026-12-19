import { createServer } from 'node:http';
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PHONE_AGENT_PORT ?? 4101);
  createPhoneStub().listen(port, '127.0.0.1', () => console.log('Twilio fixture on http://127.0.0.1:' + port));
}
