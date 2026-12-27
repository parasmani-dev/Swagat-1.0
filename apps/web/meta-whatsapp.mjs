import { createHmac, timingSafeEqual } from 'node:crypto';

export function createMetaWhatsAppSender({ accessToken, phoneNumberId, apiVersion = 'v22.0', fetcher = fetch } = {}) {
  if (!accessToken || !phoneNumberId) throw new TypeError('Meta accessToken and phoneNumberId are required');
  return {
    async sendText({ recipient, text }) {
      if (!/^[1-9][0-9]{7,14}$/.test(recipient)) throw new TypeError('Expected an international WhatsApp number');
      if (typeof text !== 'string' || !text.trim() || text.length > 4096) throw new TypeError('Invalid WhatsApp reply');
      const response = await fetcher(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ messaging_product: 'whatsapp', to: recipient, type: 'text',
          text: { body: text, preview_url: false } }),
      });
      if (!response.ok) throw new Error('WhatsApp reply was rejected');
      const { messages } = await response.json();
      if (!messages?.[0]?.id) throw new Error('WhatsApp did not acknowledge the reply');
      return { messageId: messages[0].id };
    },
    async sendTemplate({ idempotencyKey, recipient, template, language = 'en_US', parameters = [] }) {
      if (!/^\+[1-9][0-9]{7,14}$/.test(recipient)) throw new Error('Recipient must be an international phone number');
      const response = await fetcher(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json', 'x-idempotency-key': idempotencyKey },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: recipient, type: 'template', template: {
          name: template, language: { code: language },
          ...(parameters.length ? { components: [{ type: 'body', parameters: parameters.map(text => ({ type: 'text', text })) }] } : {}),
        } }),
      });
      const payload = await response.json();
      if (!response.ok) throw Object.assign(new Error(payload.error?.message ?? 'Meta WhatsApp request failed'), { status: response.status, payload });
      return { status: 'SENT', messageId: payload.messages?.[0]?.id ?? null };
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
