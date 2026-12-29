import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApiClient } from './client.mjs';
import {callingConfiguration} from './voice-gateway.mjs';

const root = fileURLToPath(new URL('./public', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.woff2':'font/woff2', '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml' };
const jsonHeaders = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const patientPaths = /^\/v1\/(?:notifications\/preferences|directory\/(?:departments|doctors)|slots|patients|verification\/(?:challenges|confirm|pin)|appointments(?:\/[a-zA-Z0-9-]+(?:\/(?:reschedule|cancel))?)?|diagnostic-orders(?:\/[a-zA-Z0-9-]+(?:\/(?:slots|visit-options|book|cancel|review\/reschedule))?)?|staff\/(?:hospital|schedule\/(?:validate|sync))|escalations(?:\/[a-zA-Z0-9-]+(?:\/assign)?)?)$/;

export function createWebHandler({
  supervisorApi, triageApi, listUnansweredTransfers, whatsappWebhook,
  apiOrigin,
  patientApiOrigin = apiOrigin ?? 'http://127.0.0.1:4100',
  phoneNumber=process.env.SWAGAT_RECEPTION_PHONE??'080 4027 0332',
  localVoiceUrl=process.env.SWAGAT_LOCAL_VOICE_URL,
  deployedVoiceOrigin=null,
  environment=process.env.NODE_ENV??'development',
} = {}) {
  const calling = callingConfiguration({phoneNumber, localVoiceUrl});
  return async (request, response) => {
    response.setHeader('X-Content-Type-Options','nosniff');
    response.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
    response.setHeader('X-Frame-Options','SAMEORIGIN');
    response.setHeader('Permissions-Policy','microphone=(), camera=(), geolocation=()');
    response.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'");
    let pathname;
    try{pathname=decodeURIComponent(request.url.split('?')[0]);if(pathname.includes('\0')||pathname.includes('\\'))throw Error();}catch{return response.writeHead(400,jsonHeaders).end(JSON.stringify({message:'Invalid request path.'}));}
    const host = request.headers.host?.split(':')[0];
    if (deployedVoiceOrigin && ['/patient','/patient.html','/pin','/pin.html','/calling','/browser-call.html'].includes(pathname)) {
      response.setHeader('Permissions-Policy','microphone=(self), camera=(), geolocation=()');
      if (['/calling','/browser-call.html'].includes(pathname)) {
        response.setHeader('Content-Security-Policy', response.getHeader('Content-Security-Policy')
          .replace("connect-src 'self'", "connect-src 'self' " + deployedVoiceOrigin)
          .replace("script-src 'self' 'unsafe-inline'", "script-src 'self' 'unsafe-inline' blob:")
          + "; worker-src 'self' blob:");
      }
    }
    if (calling.browser.available && ['127.0.0.1','localhost'].includes(host)) {
      if (['/patient','/patient.html','/pin','/pin.html','/calling','/browser-call.html'].includes(pathname)) {
        response.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
      }
      if (['/calling','/browser-call.html'].includes(pathname)) {
        const scriptOrigin = new URL(calling.browser.callerUrl).origin;
        const socketOrigin = scriptOrigin.replace('http:', 'ws:');
        const policy = response.getHeader('Content-Security-Policy')
          .replace("script-src 'self' 'unsafe-inline'", "script-src 'self' 'unsafe-inline' blob: " + scriptOrigin)
          .replace("connect-src 'self'", "connect-src 'self' " + socketOrigin)
          + "; worker-src 'self' blob:";
        response.setHeader('Content-Security-Policy', policy);
      }
    }
    if(whatsappWebhook && pathname==='/webhooks/whatsapp')return whatsappWebhook(request,response);
    if(pathname==='/frontend-config'&&request.method==='GET')return response.writeHead(200,jsonHeaders).end(JSON.stringify({environment,backendConfigured:!!patientApiOrigin,calling:'placeholder'}));
    if(pathname==='/calling-config'&&request.method==='GET')return response.writeHead(200,jsonHeaders).end(JSON.stringify(callingConfiguration({phoneNumber,localVoiceUrl})));
    if(pathname==='/patient-mode'&&request.method==='GET'){
      if(!patientApiOrigin)return response.writeHead(503,jsonHeaders).end(JSON.stringify({message:'Patient services are not connected yet. This frontend is ready for backend integration.'}));
      try{const upstream=await fetch(new URL('/health',patientApiOrigin),{signal:AbortSignal.timeout(5000)});if(!upstream.ok)throw Error();const health=await upstream.json();return response.writeHead(200,jsonHeaders).end(JSON.stringify({patientPin:!!health.patientPin,profile:health.profile,diagnostics:health.mode==='postgres',mode:health.mode}));}
      catch{return response.writeHead(502,jsonHeaders).end(JSON.stringify({message:'Hospital API unavailable.'}));}
    }
    const proxyPath=pathname.startsWith('/patient-api/')?'/v1/'+pathname.slice('/patient-api/'.length):pathname;
    if (proxyPath.startsWith('/v1/')) {
      const patientOnly=pathname.startsWith('/patient-api/')&&!/^\/v1\/(?:notifications\/preferences$|directory\/|slots(?:$)|verification\/|appointments(?:\/|$)|diagnostic-orders(?:\/|$))/.test(proxyPath);
      if (patientOnly || !patientPaths.test(proxyPath) || !['GET', 'POST','PATCH'].includes(request.method)) {
        return response.writeHead(404, jsonHeaders).end(JSON.stringify({ message: 'Route unavailable.' }));
      }
      if(!patientApiOrigin)return response.writeHead(503,jsonHeaders).end(JSON.stringify({message:'Hospital services are not connected yet. Please check back after integration.'}));
      try {
        const headers = {};
        for (const header of ['authorization', 'content-type', 'idempotency-key']) {
          if (request.headers[header]) headers[header] = request.headers[header];
        }
        const target=proxyPath+request.url.slice(pathname.length);
        const upstream = await fetch(new URL(target, patientApiOrigin), {
          method: request.method, headers, signal: AbortSignal.timeout(5000), redirect: 'error',
          ...(['POST','PATCH'].includes(request.method) && { body: request, duplex: 'half' }),
        });
        const body = await upstream.text();
        return response.writeHead(upstream.status, jsonHeaders).end(body);
      } catch {
        return response.writeHead(502, jsonHeaders).end(JSON.stringify({ message: 'Patient service unavailable.' }));
      }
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
    const pages = { '/': '/workspaces.html','/patient':'/pin.html','/pin':'/pin.html','/reception':'/hospital.html','/hospital':'/hospital.html','/nurse':'/triage.html','/calling':'/browser-call.html','/phone-call':'/phone-call.html', '/staff': '/supervisor.html', '/triage': '/triage.html' };
    if(!['GET','HEAD'].includes(request.method))return response.writeHead(405,{...jsonHeaders,Allow:'GET, HEAD'}).end(JSON.stringify({message:'Method not allowed.'}));
    const requested = pages[pathname]??pathname;
    const path = resolve(root,'.'+(requested.startsWith('/')?requested:'/'+requested));
    const localPath=relative(root,path);
    try {
      if ((!supervisorApi && path === join(root, 'supervisor.html')) ||
          (!triageApi && path === join(root, 'triage.html')&&pathname!=='/nurse')) throw new Error('not found');
      if (localPath.startsWith('..')||isAbsolute(localPath)||localPath.split(/[\\/]/).some(part=>part.startsWith('.'))||!statSync(path).isFile()) throw new Error('not found');
      response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream','cache-control':['.png','.jpg','.svg','.woff2'].includes(extname(path))?'public, max-age=86400':'no-cache' });
      if(request.method==='HEAD')return response.end();
      createReadStream(path).on('error',()=>response.destroy()).pipe(response);
    } catch {
      response.writeHead(404, { 'content-type': 'text/html; charset=utf-8','cache-control':'no-store' });
      if(request.method==='HEAD')return response.end();
      return createReadStream(join(root,'not-found.html')).on('error',()=>response.end('Page not found')).pipe(response);
    }
  };
}

export function createWebServer(options) {
  return createServer(createWebHandler(options));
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
  createWebServer({ ...desks, patientApiOrigin: new URL(clientOptions.baseUrl).origin }).listen(port, '127.0.0.1', () => console.log('Swagat web on http://127.0.0.1:' + port));
}
