const templates = {
  'appointment.confirmed': 'swagat_appointment_confirmed',
  'appointment.rescheduled': 'swagat_appointment_rescheduled',
  'appointment.cancelled': 'swagat_appointment_cancelled',
};

export function createWhatsAppNotificationWorker({ serviceApi, sender, clock = () => new Date().toISOString() }) {
  if (!serviceApi || !sender) throw new TypeError('serviceApi and sender are required');
  return async function deliver(event) {
    if (!event?.eventId || !templates[event.type]) return { status: 'SKIPPED', reason: 'UNSUPPORTED_EVENT' };
    const consent = await serviceApi.consent(event.patientId);
    if (!consent.whatsappOptIn) return { eventId: event.eventId, status: 'SKIPPED', reason: 'NO_WHATSAPP_OPT_IN' };
    const recipient = serviceApi.recipient ? (await serviceApi.recipient(event.patientId)).recipient : undefined;
    if (serviceApi.recipient && !recipient) return { eventId: event.eventId, status: 'SKIPPED', reason: 'NO_WHATSAPP_OPT_IN' };
    const result = await sender.sendTemplate({
      ...(recipient ? { recipient } : {}),
      idempotencyKey: event.eventId,
      patientId: event.patientId,
      template: templates[event.type],
      appointmentId: event.appointmentId,
    });
    return { eventId: event.eventId, status: result.status ?? 'SENT', sentAt: clock() };
  };
}

export function createMockWhatsAppSender() {
  const sent = new Map();
  return {
    sent,
    async sendTemplate(message) {
      if (sent.has(message.idempotencyKey)) return sent.get(message.idempotencyKey);
      const result = { status: 'DELIVERED', messageId: 'mock-' + message.idempotencyKey };
      sent.set(message.idempotencyKey, result);
      return result;
    },
  };
}
