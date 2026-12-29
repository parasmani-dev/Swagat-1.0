import { createNotificationApi } from './client.mjs';
import { createMetaWhatsAppSender } from './meta-whatsapp.mjs';
import { createWhatsAppReplies } from './whatsapp-replies.mjs';
import { runReportDelayLoop } from './report-delay-loop.mjs';
import { createWhatsAppChatStore } from './whatsapp-chat-store.mjs';
import { createWhatsAppIntentAssistant } from './whatsapp-intents.mjs';

// Runs in the account application's process. The notification API stays on loopback.
export function createApplicationWhatsApp({ env, apiOrigin, serviceToken, pool, sender: testSender, serviceApi: testApi }) {
  if (env.SWAGAT_NOTIFICATION_MODE !== 'meta') return null;
  const sender = testSender ?? createMetaWhatsAppSender({
    accessToken: env.META_WHATSAPP_ACCESS_TOKEN,
    phoneNumberId: env.META_WHATSAPP_PHONE_NUMBER_ID,
    apiVersion: env.META_WHATSAPP_API_VERSION || 'v27.0',
  });
  const serviceApi = testApi ?? createNotificationApi({
    baseUrl: apiOrigin + '/v1', serviceToken,
    fetcher: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(5000) }),
  });
  const chatStore = pool ? createWhatsAppChatStore(pool,env.META_APP_SECRET) : undefined;
  const assistant = chatStore ? createWhatsAppIntentAssistant({env,store:chatStore}) : undefined;
  const webhook = createWhatsAppReplies({
    verifyToken: env.META_WEBHOOK_VERIFY_TOKEN, appSecret: env.META_APP_SECRET,
    phoneNumberId: env.META_WHATSAPP_PHONE_NUMBER_ID,
    apiVersion: env.META_WHATSAPP_API_VERSION, portalUrl: env.APP_ORIGIN, sender,
    assistant, chatStore,
    onStatus: (id, status) => serviceApi.recordMetaStatus(id, status),
  });
  const controller = new AbortController();
  let workers = [];
  return {
    webhook,
    start() {
      if (workers.length) return;
      workers = [true, false].map(appointments => runReportDelayLoop({
        serviceApi, sender, appointments, signal: controller.signal,
        onError() { console.error('WhatsApp notification service temporarily unavailable.'); },
      }));
    },
    async stop() { controller.abort(); await Promise.all(workers); },
  };
}
