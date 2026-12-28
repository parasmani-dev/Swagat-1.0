import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createPostgresApi } from '../api/server.mjs';
import { createNotificationApi } from './client.mjs';
import { createMetaStatusHandler, createMetaWebhookRoute, META_WEBHOOK_PATH } from './meta-webhook-server.mjs';
import { createMetaWhatsAppSender } from './meta-whatsapp.mjs';
import { runReportDelayLoop } from './report-delay-loop.mjs';
import { createWebHandler } from './server.mjs';

const { Pool } = pg;
const demoCookie = '__Host-swagat-demo';

function protectDemo(password) {
  const session = createHmac('sha256', password).update('swagat-demo-session').digest('hex');
  const expected = Buffer.from('demo:' + password);
  const matches = (actual, value) => actual.length === value.length && timingSafeEqual(actual, value);
  return (request, response) => {
    const cookie = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(demoCookie + '='));
    if (cookie && matches(Buffer.from(cookie), Buffer.from(demoCookie + '=' + session))) return true;
    const authorization = request.headers.authorization;
    if (authorization?.startsWith('Basic ') && matches(Buffer.from(authorization.slice(6), 'base64'), expected)) {
      response.setHeader('Set-Cookie', demoCookie + '=' + session + '; Path=/; HttpOnly; Secure; SameSite=Strict');
      return true;
    }
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Swagat demo"', 'Cache-Control': 'no-store' }).end('Demo sign-in required');
    return false;
  };
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

export async function startRenderService({ env = process.env, pool: testPool, sender: testSender } = {}) {
  const serviceToken = env.SWAGAT_SERVICE_TOKEN;
  const demoPassword = env.SWAGAT_DEMO_PASSWORD;
  if (env.SWAGAT_NOTIFICATION_MODE !== 'meta') throw new Error('Set SWAGAT_NOTIFICATION_MODE=meta');
  if (!testPool && !env.DATABASE_URL) throw new Error('Set DATABASE_URL');
  if (!serviceToken || serviceToken.length < 24 || !demoPassword || demoPassword.length < 24 || demoPassword === serviceToken) {
    throw new Error('Set distinct private SWAGAT_SERVICE_TOKEN and SWAGAT_DEMO_PASSWORD values of at least 24 characters');
  }
  if (!env.META_WEBHOOK_VERIFY_TOKEN || !env.META_APP_SECRET) throw new Error('Set META_WEBHOOK_VERIFY_TOKEN and META_APP_SECRET');
  const sender = testSender ?? createMetaWhatsAppSender({
    accessToken: env.META_WHATSAPP_ACCESS_TOKEN, phoneNumberId: env.META_WHATSAPP_PHONE_NUMBER_ID,
    apiVersion: env.META_WHATSAPP_API_VERSION,
  });
  const port = Number(env.PORT ?? 10000);
  const pool = testPool ?? new Pool({ connectionString: env.DATABASE_URL, max: 5, connectionTimeoutMillis: 3000 });
  const onPoolError = error => console.error('Database connection lost', error.code ?? error.name);
  pool.on('error', onPoolError);
  let internal, server;
  try {
    internal = await createPostgresApi({ pool, serviceToken });
    await listen(internal, 0, '127.0.0.1');
    const origin = 'http://127.0.0.1:' + internal.address().port;
    const serviceApi = createNotificationApi({
      baseUrl: origin + '/v1', serviceToken,
      fetcher: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(5000) }),
    });
    const webhook = createMetaWebhookRoute({
      verifyToken: env.META_WEBHOOK_VERIFY_TOKEN, appSecret: env.META_APP_SECRET,
      onEvent: createMetaStatusHandler(serviceApi),
    });
    const portal = createWebHandler({ patientApiOrigin: origin });
    const authorizeDemo = protectDemo(demoPassword);
    server = createServer(async (request, response) => {
      const path = request.url.split('?')[0];
      if (path === '/health' && request.method === 'GET') {
        let ready = true;
        try { await pool.query({ text: 'SELECT 1', query_timeout: 3000 }); }
        catch { ready = false; }
        return response.writeHead(ready ? 200 : 503, { 'Cache-Control': 'no-store' }).end(ready ? 'ready' : 'unavailable');
      }
      if (path === META_WEBHOOK_PATH) return webhook(request, response);
      if (authorizeDemo(request, response)) return portal(request, response);
    });
    await listen(server, port, '0.0.0.0');

    const controller = new AbortController();
    const workers = [true, false].map(appointments => runReportDelayLoop({
      serviceApi, sender, appointments, signal: controller.signal,
      onError(error) { console.error('Notification poll failed', error.code ?? error.name); },
    }));
    let stopped;
    return {
      server,
      stop() {
        stopped ??= (async () => {
          controller.abort();
          await Promise.all([close(server), ...workers]);
          await close(internal);
          pool.off('error', onPoolError);
          if (!testPool) await pool.end();
        })();
        return stopped;
      },
    };
  } catch (error) {
    if (server?.listening) await close(server);
    if (internal?.listening) await close(internal);
    pool.off('error', onPoolError);
    if (!testPool) await pool.end();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const runtime = await startRenderService();
    console.log('Swagat ready on port', runtime.server.address().port);
    const stop = () => runtime.stop().catch(() => { process.exitCode = 1; });
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  } catch (error) {
    console.error('Swagat startup failed', error.code ?? error.name);
    process.exitCode = 1;
  }
}
