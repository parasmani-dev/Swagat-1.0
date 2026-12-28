import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createNotificationApi } from './client.mjs';
import { createMetaWebhookHandler } from './meta-webhook.mjs';
import { createMetaWhatsAppSender } from './meta-whatsapp.mjs';
import { createWhatsAppConversationService } from './whatsapp-conversation.mjs';

export const META_WEBHOOK_PATH = '/webhooks/whatsapp';

export function createMetaWebhookRoute({ verifyToken, appSecret, onEvent } = {}) {
  if (!verifyToken || !appSecret) throw new Error('Set META_WEBHOOK_VERIFY_TOKEN and META_APP_SECRET.');
  const webhook = createMetaWebhookHandler({ verifyToken, appSecret, onEvent });
  return async (request, response) => {
    if (request.url.split('?')[0] !== META_WEBHOOK_PATH) {
      response.writeHead(404).end('Not found');
      return;
    }
    try {
      await webhook(request, response);
    } catch {
      if (!response.headersSent) response.writeHead(500).end('Webhook processing failed');
      else response.end();
    }
  };
}

export function createMetaWebhookServer(options) {
  return createServer(createMetaWebhookRoute(options));
}

export function createMetaStatusHandler(serviceApi, { sender, conversation } = {}) {
  return async ({ messages, statuses }) => {
    if (serviceApi) {
      for (const item of statuses ?? []) {
        if (typeof item?.id !== 'string' || !item.id || item.id.length > 512) continue;
        if (!['sent', 'delivered', 'read', 'failed'].includes(item.status)) continue;
        await serviceApi.recordMetaStatus(item.id, item.status.toUpperCase());
      }
    }
    for (const message of messages ?? []) {
      if (message?.type !== 'text' || typeof message.id !== 'string' || typeof message.from !== 'string') continue;
      const body = typeof message.text?.body === 'string' ? message.text.body : '';
      const result = conversation?.reply ? await conversation.reply({ messageId: message.id, from: message.from, text: body }) : null;
      if (result?.reply && !result.duplicate && sender?.sendText) {
        const sent = await sender.sendText({ idempotencyKey: 'wa-reply:' + message.id, recipient: '+' + message.from.replace(/^\+/, ''), text: result.reply });
        console.log('WhatsApp conversational reply sent', { messageId: sent.messageId });
      }
    }
    console.log('WhatsApp webhook received', { messages: messages?.length ?? 0, statuses: statuses?.length ?? 0 });
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.META_WEBHOOK_PORT || 4174);
  const tracking = process.env.SWAGAT_NOTIFICATION_MODE === 'meta';
  const serviceApi = tracking ? createNotificationApi({
    baseUrl: process.env.SWAGAT_API_URL,
    serviceToken: process.env.SWAGAT_SERVICE_TOKEN || 'mock-service',
  }) : null;
  const sender = process.env.META_WHATSAPP_ACCESS_TOKEN && process.env.META_WHATSAPP_PHONE_NUMBER_ID
    ? createMetaWhatsAppSender({
      accessToken: process.env.META_WHATSAPP_ACCESS_TOKEN,
      phoneNumberId: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
      apiVersion: process.env.META_WHATSAPP_API_VERSION || 'v27.0',
    }) : null;
  const conversation = createWhatsAppConversationService();
  const server = createMetaWebhookServer({
    verifyToken: process.env.META_WEBHOOK_VERIFY_TOKEN,
    appSecret: process.env.META_APP_SECRET,
    onEvent: createMetaStatusHandler(serviceApi, { sender, conversation }),
  });
  server.listen(port, '127.0.0.1', () => console.log(`WhatsApp webhook on http://127.0.0.1:${port}${META_WEBHOOK_PATH}`));
}
