import { setTimeout as wait } from 'node:timers/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createNotificationApi } from './client.mjs';
import { createNotificationRunner } from './notification-worker.mjs';
import { createMetaWhatsAppSender } from './meta-whatsapp.mjs';
import { createMockWhatsAppSender } from './whatsapp-notifications.mjs';

export async function runReportDelayLoop({ serviceApi, sender, smsSender, intervalMs = 2000, appointments = false, signal, onResults = () => {}, onError = () => {} }) {
  if (!Number.isFinite(intervalMs) || intervalMs < 100) throw new RangeError('Invalid notification poll interval');
  const run = createNotificationRunner({
    serviceApi: {
      ...serviceApi,
      // The wrapper selects one stream; do not let the runner bypass it.
      pendingEvents: undefined,
      events: () => serviceApi.pendingEvents
        ? serviceApi.pendingEvents(appointments ? 'appointments' : 'reports')
        : serviceApi.events().then(events => events.filter(event => appointments ? event.type.startsWith('appointment.') : event.type === 'report.delayed')),
    },
    sender, smsSender,
  });
  while (!signal?.aborted) {
    try { onResults(await run()); }
    catch (error) { onError(error); }
    if (signal?.aborted) break;
    try { await wait(intervalMs, undefined, { signal }); }
    catch (error) { if (error.name !== 'AbortError') throw error; }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.env.SWAGAT_NOTIFICATION_MODE || 'mock';
  if (!['mock', 'meta'].includes(mode)) throw new Error('Invalid SWAGAT_NOTIFICATION_MODE');
  const appointments = process.argv.includes('--appointments');
  if (mode === 'meta' && appointments) {
    const api = new URL(process.env.SWAGAT_API_URL || 'http://127.0.0.1:4100/v1');
    const response = await fetch(new URL('/health', api), { signal: AbortSignal.timeout(5000) });
    if (!response.ok || (await response.json()).mode !== 'postgres') {
      throw new Error('Meta appointment notifications require PostgreSQL mode.');
    }
  }
  const serviceApi = createNotificationApi({ baseUrl: process.env.SWAGAT_API_URL, serviceToken: process.env.SWAGAT_SERVICE_TOKEN || 'mock-service' });
  if (mode === 'mock') {
    // The legacy local mock API has no PostgreSQL pending-events route.
    delete serviceApi.pendingEvents;
  }
  const sender = mode === 'mock' ? createMockWhatsAppSender() : createMetaWhatsAppSender({ accessToken: process.env.META_WHATSAPP_ACCESS_TOKEN, phoneNumberId: process.env.META_WHATSAPP_PHONE_NUMBER_ID, apiVersion: process.env.META_WHATSAPP_API_VERSION });
  let smsSender;
  if (mode === 'mock') {
    const mock = createMockWhatsAppSender();
    smsSender = { sendMessage: message => mock.sendTemplate(message) };
  } else if (process.env.SWAGAT_SMS_ADAPTER_MODULE) {
    const module = await import(pathToFileURL(resolve(process.env.SWAGAT_SMS_ADAPTER_MODULE)).href);
    smsSender = await module.createSmsSender();
  }
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  console.log(`Swagat ${appointments ? 'appointment' : 'report-delay'} notification worker (${mode})`);
  await runReportDelayLoop({ serviceApi, sender, smsSender, appointments, signal: controller.signal,
    onResults(results) { for (const result of results) if (result.status !== 'SKIPPED') console.log(result.status, result.channel ?? ''); },
    onError(error) { console.error('Report-delay notification poll failed', error.code ?? error.name); },
  });
}
