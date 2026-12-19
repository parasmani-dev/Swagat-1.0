import { createNotificationApi } from './client.mjs';
import { createWhatsAppNotificationWorker } from './whatsapp-notifications.mjs';

export function createNotificationRunner({ serviceApi, sender, clock } = {}) {
  const deliver = createWhatsAppNotificationWorker({ serviceApi, sender, clock });
  return async function runOnce() {
    const results = [];
    for (const event of await serviceApi.events()) {
      const result = await deliver(event);
      if (result.status === 'SENT' || result.status === 'DELIVERED') {
        await serviceApi.recordDelivery(event.eventId, result.status);
      }
      results.push({ eventId: event.eventId, ...result });
    }
    return results;
  };
}

export function createMockNotificationRunner({ sender, fetcher } = {}) {
  const serviceApi = createNotificationApi({ fetcher });
  return createNotificationRunner({ serviceApi, sender });
}
