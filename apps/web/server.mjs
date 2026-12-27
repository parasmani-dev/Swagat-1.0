import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApiClient } from './client.mjs';
import { createWhatsAppReplies } from './whatsapp-replies.mjs';

const root = fileURLToPath(new URL('./public', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
const jsonHeaders = { 'content-type': 'application/json', 'cache-control': 'no-store' };
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function createWebServer({ supervisorApi, triageApi, listUnansweredTransfers, patientBaseUrl, whatsappWebhook, apiOrigin = patientBaseUrl ?? "http://127.0.0.1:4100" } = {}) {
  return createServer(async (request, response) => {
    const pathname = request.url.split('?')[0];
    if (whatsappWebhook && pathname === '/webhooks/whatsapp') return whatsappWebhook(request, response);
    if (patientBaseUrl && request.method === 'GET' && pathname === '/patient-mode') {
      try {
        const health = await fetch(new URL('/health', patientBaseUrl), { signal: AbortSignal.timeout(3000) });
        const { patientPin, mode, profile } = await health.json();
        return response.writeHead(200, jsonHeaders).end(JSON.stringify({ patientPin: !!patientPin, ...(profile && { profile }), diagnostics: mode === 'postgres' }));
      } catch {
        return response.writeHead(502, jsonHeaders).end(JSON.stringify({ message: 'Hospital API unavailable.' }));
      }
    }
    if (supervisorApi && patientBaseUrl && request.method === 'POST' && ['/staff/register', '/staff/pin-setup', '/staff/recover-id'].includes(pathname)) {
      if (request.headers['content-type'] !== 'application/json' || request.headers['sec-fetch-site'] === 'cross-site') {
        return response.writeHead(403).end();
      }
      try {
        const body = await readBody(request);
        if (!body) return response.writeHead(413, jsonHeaders).end(JSON.stringify({ message: 'Request too large.' }));
        const upstream = await fetch(new URL('/internal/reception/' + pathname.slice('/staff/'.length), patientBaseUrl), {
          method: 'POST', headers: { authorization: 'Bearer mock-supervisor', 'content-type': 'application/json' },
          body, redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        return response.writeHead(upstream.status, jsonHeaders).end(await upstream.text());
      } catch {
        return response.writeHead(502, jsonHeaders).end(JSON.stringify({ message: 'Hospital API unavailable.' }));
      }
    }
    if (patientBaseUrl && pathname.startsWith('/patient-api/')) {
      const path = pathname.slice('/patient-api'.length);
      const allowed = request.method === 'GET'
        ? ['/appointments', '/directory/departments', '/directory/doctors', '/slots']
        : request.method === 'POST' ? ['/verification/challenges', '/verification/confirm', '/verification/pin', '/appointments'] : [];
      const cancellation = request.method === 'POST' && /^\/appointments\/[a-zA-Z0-9-]+\/cancel$/.test(path);
      const diagnostic = request.method === 'GET'
        ? /^\/diagnostic-orders(?:\/[a-zA-Z0-9-]+\/visit-options)?$/.test(path)
        : request.method === 'POST' && /^\/diagnostic-orders\/[a-zA-Z0-9-]+\/(?:book|review\/reschedule)$/.test(path);
      if (!allowed.includes(path) && !cancellation && !diagnostic) return response.writeHead(404).end();
      const headers = {};
      for (const name of ['authorization', 'content-type', 'idempotency-key']) {
        if (request.headers[name]) headers[name] = request.headers[name];
      }
      try {
        const body = request.method === 'POST' ? await readBody(request) : undefined;
        if (body === null) return response.writeHead(413, jsonHeaders).end(JSON.stringify({ message: 'Request too large.' }));
        const upstream = await fetch(patientBaseUrl + request.url.slice('/patient-api'.length), {
          method: request.method, headers, redirect: 'error', signal: AbortSignal.timeout(5000),
          body,
        });
        const data = await upstream.text();
        return response.writeHead(upstream.status, jsonHeaders).end(data);
      } catch {
        return response.writeHead(502, jsonHeaders).end(JSON.stringify({ message: 'Hospital API unavailable.' }));
      }
    }
    if(pathname.startsWith('/v1/')){
      const allowed=/^\/v1\/(?:staff\/(?:hospital|schedule\/(?:validate|sync))|directory\/(?:departments|doctors)|slots|patients|verification\/(?:challenges|confirm)|appointments(?:\/[a-zA-Z0-9-]+(?:\/(?:cancel|reschedule))?)?|diagnostic-orders(?:\/[a-zA-Z0-9-]+(?:\/(?:slots|book|cancel|review\/reschedule))?)?|escalations(?:\/[a-zA-Z0-9-]+(?:\/assign)?)?)$/;
      if(!allowed.test(pathname)||!['GET','POST','PATCH'].includes(request.method))return response.writeHead(404,jsonHeaders).end(JSON.stringify({message:'Route unavailable.'}));
      try{
        const headers={};for(const name of ['authorization','content-type','idempotency-key'])if(request.headers[name])headers[name]=request.headers[name];
        const upstream=await fetch(new URL(request.url,apiOrigin),{method:request.method,headers,redirect:'error',signal:AbortSignal.timeout(15000),...(['POST','PATCH'].includes(request.method)?{body:request,duplex:'half'}:{})});
        return response.writeHead(upstream.status,jsonHeaders).end(await upstream.text());
      }catch{return response.writeHead(502,jsonHeaders).end(JSON.stringify({message:'Swagat API unavailable.'}));}
    }
    const desk = pathname.split('/')[1];
    const deskApi = desk === 'staff' ? supervisorApi : desk === 'triage' ? triageApi : undefined;
    if (deskApi && request.method === 'GET' && pathname === '/' + desk + '/cases') {
      try {
        const cases = await deskApi('/escalations');
        if (desk === 'staff' && listUnansweredTransfers) {
          const unanswered = new Set(await listUnansweredTransfers().catch(() => []));
          for (const item of cases) {
            if (unanswered.has(item.callId)) item.transferStatus = 'NO_ANSWER';
          }
        }
        response.writeHead(200, jsonHeaders).end(JSON.stringify(cases));
      } catch {
        response.writeHead(502, jsonHeaders).end(JSON.stringify({ message: 'Unable to load the queue.' }));
      }
      return;
    }
    const change = pathname.match(/^\/(?:staff|triage)\/cases\/([a-f0-9-]{36})\/(assign|accept)$/);
    const action = desk === 'staff' ? 'assign' : 'accept';
    if (deskApi && request.method === 'POST' && change?.[2] === action) {
      if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
        return response.writeHead(415, jsonHeaders).end(JSON.stringify({ message: 'Send an application/json request.' }));
      }
      request.resume();
      try {
        const casePath = '/escalations/' + change[1];
        const item = action === 'assign'
          ? await deskApi(casePath + '/assign', { method: 'POST', body: { assigneeId: 'NUR001' } })
          : await deskApi(casePath, { method: 'PATCH', body: { status: 'ACCEPTED' } });
        response.writeHead(200, jsonHeaders).end(JSON.stringify(item));
      } catch (error) {
        if (error.status === 404 || error.status === 409) {
          return response.writeHead(error.status, jsonHeaders).end(JSON.stringify({ message: error.message }));
        }
        response.writeHead(502, jsonHeaders).end(JSON.stringify({ message: 'Could not ' + action + ' the case.' }));
      }
      return;
    }
    const pages = { '/': '/index.html','/pin':'/pin.html','/hospital':'/hospital.html', '/staff': '/supervisor.html', '/triage': '/triage.html' };
    const requested = (pathname === '/'||pathname==='/hospital'||pathname==='/pin'|| (deskApi && pathname === '/' + desk)) ? pages[pathname] : pathname;
    const path = join(root, requested);
    try {
      if ((!supervisorApi && path === join(root, 'supervisor.html')) ||
          (!triageApi && path === join(root, 'triage.html'))) throw new Error('not found');
      if (!path.startsWith(root) || !statSync(path).isFile()) throw new Error('not found');
      response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' });
      createReadStream(path).pipe(response);
    } catch { response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found'); }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? process.env.WEB_PORT ?? 4173);
  const clientOptions = {
    baseUrl: (process.env.SWAGAT_API_URL ?? ('http://127.0.0.1:' + Number(process.env.MOCK_API_PORT ?? 4100) + '/v1')).replace(/\/+$/, ''),
    fetcher: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(3000) }),
  };
  const desks = process.env.SWAGAT_ENABLE_MOCK_STAFF === '1' ? {
    supervisorApi: createApiClient({ ...clientOptions, token: 'mock-supervisor' }),
    triageApi: createApiClient({ ...clientOptions, token: 'mock-triage' }),
  } : {};
  const outcomeToken = process.env.SWAGAT_TRANSFER_OUTCOME_TOKEN;
  if (desks.supervisorApi && outcomeToken) {
    const port = Number(process.env.EXOTEL_PHONE_PORT ?? 5002);
    const requestOutcomes = createApiClient({
      ...clientOptions, baseUrl: 'http://127.0.0.1:' + port + '/internal/' + encodeURIComponent(outcomeToken),
    });
    desks.listUnansweredTransfers = () => requestOutcomes('/unanswered-transfers');
  }
  const whatsappWebhook = process.env.SWAGAT_WHATSAPP_REPLIES === '1' ? createWhatsAppReplies({
    verifyToken: process.env.META_WEBHOOK_VERIFY_TOKEN,
    appSecret: process.env.META_APP_SECRET,
    accessToken: process.env.META_WHATSAPP_ACCESS_TOKEN,
    phoneNumberId: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
    apiVersion: process.env.META_WHATSAPP_API_VERSION || undefined,
    portalUrl: process.env.SWAGAT_PUBLIC_PORTAL_URL,
  }) : undefined;
  const host = process.env.WEB_HOST ?? '127.0.0.1';
  createWebServer({ ...desks, whatsappWebhook, patientBaseUrl: clientOptions.baseUrl }).listen(port, host,
    () => console.log('Swagat web listening on port ' + port));
}
