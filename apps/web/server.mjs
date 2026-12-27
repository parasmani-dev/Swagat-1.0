import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApiClient } from './client.mjs';

const root = fileURLToPath(new URL('./public', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
const jsonHeaders = { 'content-type': 'application/json', 'cache-control': 'no-store' };
export function createWebServer({ supervisorApi, triageApi, listUnansweredTransfers,apiOrigin='http://127.0.0.1:4100' } = {}) {
  return createServer(async (request, response) => {
    const pathname = request.url.split('?')[0];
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
    const pages = { '/': '/index.html','/hospital':'/hospital.html', '/staff': '/supervisor.html', '/triage': '/triage.html' };
    const requested = (pathname === '/'||pathname==='/hospital'|| (deskApi && pathname === '/' + desk)) ? pages[pathname] : pathname;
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
  const port = Number(process.env.WEB_PORT ?? 4173);
  const clientOptions = {
    baseUrl: 'http://127.0.0.1:' + Number(process.env.MOCK_API_PORT ?? 4100) + '/v1',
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
  createWebServer({...desks,apiOrigin:'http://127.0.0.1:'+Number(process.env.MOCK_API_PORT??4100)}).listen(port, '127.0.0.1', () => console.log('Swagat web on http://127.0.0.1:' + port));
}
