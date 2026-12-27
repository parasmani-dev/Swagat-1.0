import { createHmac, timingSafeEqual } from 'node:crypto';

export function createMetaWhatsAppSender({ accessToken, phoneNumberId, apiVersion = 'v22.0', fetcher = fetch } = {}) {
  if (!accessToken || !phoneNumberId) throw new TypeError('Meta accessToken and phoneNumberId are required');
  return {
    tracksMetaDelivery: true,
    async sendText({ idempotencyKey, recipient, text }) {
      if (!/^\+?[1-9][0-9]{7,14}$/.test(recipient)) throw new Error('Recipient must be an international phone number');
      if(typeof text !== 'string' || !text.trim() || text.length > 4096)throw new TypeError('Invalid WhatsApp reply');
      const response = await fetcher(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
        method: 'POST', signal: AbortSignal.timeout(12000),
        headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json', ...(idempotencyKey && {'x-idempotency-key': idempotencyKey}) },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: recipient, type: 'text', text: { preview_url: false, body: text } }),
      });
      const payload = await response.json();
      if (!response.ok) throw Object.assign(new Error(payload.error?.message ?? 'Meta WhatsApp request failed'), { status: response.status, payload });
      const messageId = payload.messages?.[0]?.id;
      if (typeof messageId !== 'string' || !messageId) throw new Error('Meta did not return a message ID');
      return { status: 'SENT', messageId };
    },
    async sendTemplate({ idempotencyKey, recipient, template, language = 'en', parameters = [] }) {
      if (!/^\+[1-9][0-9]{7,14}$/.test(recipient)) throw new Error('Recipient must be an international phone number');
      const response = await fetcher(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json', 'x-idempotency-key': idempotencyKey },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: recipient, type: 'template', template: {
          name: template, language: { code: language },
          ...(parameters.length ? { components: [{ type: 'body', parameters: parameters.map(text => ({ type: 'text', text })) }] } : {}),
        } }),
      });
      const payload = await response.json();
      if (!response.ok) throw Object.assign(new Error(payload.error?.message ?? 'Meta WhatsApp request failed'), { status: response.status, payload });
      const messageId = payload.messages?.[0]?.id;
      if (typeof messageId !== 'string' || !messageId) throw new Error('Meta did not return a message ID');
      return { status: 'SENT', messageId };
    },
  };
}

export function verifyMetaWebhookSignature(rawBody, signature, appSecret) {
  if (!signature?.startsWith('sha256=') || !appSecret) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const supplied = signature.slice('sha256='.length);
  if (!/^[a-f0-9]{64}$/i.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(supplied, 'hex'));
}

export function verifyMetaWebhookChallenge({ mode, token, challenge, expectedToken }) {
  return mode === 'subscribe' && token && expectedToken && token === expectedToken ? challenge : null;
}
