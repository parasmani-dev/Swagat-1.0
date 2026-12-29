import { createMetaWebhookHandler } from './meta-webhook.mjs';
import { createMetaWhatsAppSender } from './meta-whatsapp.mjs';

export function createWhatsAppReplies({ verifyToken, appSecret, accessToken, phoneNumberId, apiVersion, portalUrl, sender, onStatus, assistant, chatStore } = {}) {
  if (!verifyToken || !appSecret || !/^\d+$/.test(phoneNumberId ?? '') || !portalUrl) {
    throw new Error('WhatsApp replies require webhook secrets, a business phone number ID and a public portal URL');
  }
  const portal = new URL(portalUrl);
  if (portal.protocol !== 'https:' || portal.username || portal.password || portal.search || portal.hash) {
    throw new Error('WhatsApp portal URL must be a clean HTTPS URL');
  }
  if (apiVersion && !/^v\d+\.\d+$/.test(apiVersion)) throw new Error('Invalid Meta API version');
  const outbound = sender ?? createMetaWhatsAppSender({ accessToken, phoneNumberId, apiVersion });
  return createMetaWebhookHandler({ verifyToken, appSecret, async onEvent(event) {
    if (event.metadata?.phone_number_id !== phoneNumberId) return;
    for (const status of event.statuses ?? []) {
      if (onStatus && ['sent', 'delivered', 'read', 'failed'].includes(status.status)) {
        await onStatus(status.id, status.status.toUpperCase());
      }
    }
    for (const message of event.messages) {
      if (message.type !== 'text' || !/^[1-9][0-9]{7,14}$/.test(message.from ?? '') ||
          typeof message.text?.body !== 'string') continue;
      const command = message.text.body.trim().toLowerCase();
      if (['stop', 'unsubscribe'].includes(command)) continue;
      if (chatStore && !await chatStore.claim(message.id)) continue;
      let attempted = false;
      try {
      if (chatStore && !await chatStore.take('inbound:'+message.from,20,60)) {
        await chatStore.sent(message.id);
        continue;
      }
      const reply = /^(book(?:ing)?|appointments?|reschedule|cancel|report(?:s| delay)?)\b/.test(command)
        ? `For appointments and report updates, sign in to the Swagat patient portal: ${portal.href}`
        : `Swagat Care Hospital. Reply BOOK or REPORT for help, or open ${portal.href}. Keep your PIN private.`;
      const text = assistant ? await assistant.respond(message.text.body,message.from,portal.href) : reply;
      attempted = true;
      const sent = await outbound.sendText({ recipient: message.from, text });
      if (chatStore) await chatStore.sent(message.id);
      if (onStatus && sent?.messageId) await onStatus(sent.messageId,'SENT');
      } catch (error) {
        if (chatStore) await chatStore.failed(message.id,!attempted || error.definiteFailure === true);
        throw error;
      }
    }
  } });
}
