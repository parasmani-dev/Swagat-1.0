import { createNotificationApi } from './client.mjs';
import { createWhatsAppNotificationWorker } from './whatsapp-notifications.mjs';

export function createNotificationRunner({ serviceApi, sender, smsSender, clock } = {}) {
  const deliver = createWhatsAppNotificationWorker({ serviceApi, sender, clock });
  async function deliverReportDelay(event) {
    if (!serviceApi.claimReportDelay || !serviceApi.reportDelayCallback) return { status: 'SKIPPED', reason: 'DELAY_ROUTING_UNAVAILABLE' };
    const route = await serviceApi.claimReportDelay(event.eventId, sender.tracksMetaDelivery);
    if (route.channel === 'NONE') return { status: 'SKIPPED', reason: route.reason };
    // Recheck the current consent and report state immediately before dispatch.
    const current = await serviceApi.reportDelayRoute(event.eventId);
    if (current.channel === 'NONE') return { status: 'SKIPPED', reason: current.reason };
    const channelSender = current.channel === 'WHATSAPP' ? sender : current.channel === 'SMS' ? smsSender : null;
    if (!channelSender) {
      const callback = await serviceApi.reportDelayCallback(event.eventId);
      return { status: 'CALLBACK_QUEUED', caseId: callback.caseId };
    }
    try {
      const message = { idempotencyKey: event.eventId, recipient: current.recipient, patientId: event.patientId, template: 'swagat_report_delayed' };
      const result = current.channel === 'SMS' ? await channelSender.sendMessage({ ...message, body: 'Swagat: There is an update to your hospital appointment. Sign in to the patient portal or call Swagat to review your options.' }) : await channelSender.sendTemplate(message);
      if (!['SENT', 'DELIVERED'].includes(result.status)) throw Object.assign(new Error('Notification delivery failed'),{definiteFailure:result.status==='FAILED'});
      return { status: result.status, channel: current.channel,
        ...(current.channel === 'WHATSAPP' && sender.tracksMetaDelivery && { messageId: result.messageId }),
      };
    } catch (error) {
      const meta=current.channel==='WHATSAPP' && sender.tracksMetaDelivery;
      if(meta && !error.definiteFailure)return {status:'FAILED',reason:'PROVIDER_OUTCOME_UNKNOWN'};
      await serviceApi.recordDelivery(event.eventId, 'FAILED');
      if(meta)return {status:'FAILED',reason:'PROVIDER_ERROR'};
      const callback = await serviceApi.reportDelayCallback(event.eventId);
      return { status: 'CALLBACK_QUEUED', caseId: callback.caseId };
    }
  }
  async function deliverAppointment(event) {
    if (!serviceApi.claimAppointmentNotification) return deliver(event);
    if (!['appointment.confirmed', 'appointment.rescheduled', 'appointment.cancelled'].includes(event.type)) return { status: 'SKIPPED', reason: 'UNSUPPORTED_EVENT' };
    const claim = await serviceApi.claimAppointmentNotification(event.eventId, sender.tracksMetaDelivery);
    if (claim.channel === 'NONE') return { status: 'SKIPPED', reason: claim.reason };
    const current = await serviceApi.appointmentNotificationRoute(event.eventId);
    if (current.channel === 'NONE') return { status: 'SKIPPED', reason: current.reason };
    try {
      const result = await deliver(event);
      if (result.status === 'FAILED') await serviceApi.recordDelivery(event.eventId, 'FAILED');
      return result;
    } catch (error) {
      // A lost response may follow a successful send. Keep that Meta claim for
      // reconciliation; only an explicit provider rejection is safe to retry.
      if(sender.tracksMetaDelivery && !error.definiteFailure)return {status:'FAILED',reason:'PROVIDER_OUTCOME_UNKNOWN'};
      await serviceApi.recordDelivery(event.eventId, 'FAILED');
      return { status: 'FAILED', reason: 'PROVIDER_ERROR' };
    }
  }
  return async function runOnce() {
    const results = [];
    // Prefer the indexed pending queries. The full event ledger remains a compatibility
    // fallback for the mock API, but production PostgreSQL should never scan it every poll.
    const events = serviceApi.pendingEvents
      ? [...await serviceApi.pendingEvents('appointments'), ...await serviceApi.pendingEvents('reports')]
      : await serviceApi.events();
    for (const event of events) {
      const result = event.type === 'report.delayed' ? await deliverReportDelay(event) : await deliverAppointment(event);
      if (result.status === 'SENT' || result.status === 'DELIVERED') {
        await serviceApi.recordDelivery(event.eventId, result.status, result.messageId);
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
