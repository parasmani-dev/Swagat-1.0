const templates = {
  'appointment.confirmed': 'swagat_appointment_confirmed',
  'appointment.rescheduled': 'swagat_appointment_rescheduled',
  'appointment.cancelled': 'swagat_appointment_cancelled',
  'report.delayed': 'swagat_report_delayed',
};

export function createWhatsAppNotificationWorker({ serviceApi, sender, clock = () => new Date().toISOString() }) {
  if (!serviceApi || !sender) throw new TypeError('serviceApi and sender are required');
  return async function deliver(event) {
    if (!event?.eventId || !templates[event.type]) return { status: 'SKIPPED', reason: 'UNSUPPORTED_EVENT' };
    const consent = await serviceApi.consent(event.patientId);
    if (!consent.whatsappOptIn) return { eventId: event.eventId, status: 'SKIPPED', reason: 'NO_WHATSAPP_OPT_IN' };
    const recipient = serviceApi.recipient ? (await serviceApi.recipient(event.patientId)).recipient : undefined;
    if (!recipient) return { eventId: event.eventId, status: 'SKIPPED', reason: 'NO_RECIPIENT' };
    const result = await sender.sendTemplate({
      idempotencyKey: event.eventId,
      recipient,
      patientId: event.patientId,
      template: templates[event.type],
      appointmentId: event.appointmentId,
    });
    return { eventId: event.eventId, status: result.status ?? 'SENT', sentAt: clock(), ...(sender.tracksMetaDelivery && result.messageId && { messageId: result.messageId }) };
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
