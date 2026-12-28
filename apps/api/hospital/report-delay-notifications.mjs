import { randomUUID } from 'node:crypto';
import { transaction } from './synthetic-adapter.mjs';

const approvalFields = 'approval_id AS "approvalId", status, review_slot_id AS "originalSlotId", ready_at AS "readyAt", created_at AS "createdAt", approved_slot_id AS "approvedSlotId", approved_at AS "approvedAt"';

export async function currentReviewApproval(db, orderId) {
  const { rows: [approval] } = await db.query(`SELECT ${approvalFields} FROM swagat_review_approvals WHERE order_id = $1 ORDER BY created_at DESC, approval_id DESC LIMIT 1`, [orderId]);
  return approval ?? null;
}

// Called while the diagnostic order is locked, within its report transaction.
export async function reconcileReviewApproval(db, order, report, booking, reviewStartsAt) {
  const orderId = order.externalId;
  const readyAt = report.actualReadyAt ?? report.expectedReadyAt;
  const blocked = ['CANCELLED', 'REQUIRES_STAFF_REVIEW'].includes(report.status);
  const needsChange = !blocked && readyAt && Date.parse(readyAt) + (order.reviewBufferMinutes ?? 0) * 60000 > Date.parse(reviewStartsAt);
  const pending = await currentReviewApproval(db, orderId);
  let approval = pending;
  if (pending?.status === 'AWAITING_PATIENT' && (!needsChange || Date.parse(pending.readyAt) !== Date.parse(readyAt) || pending.originalSlotId !== booking.review.slotId)) {
    await db.query('UPDATE swagat_review_approvals SET status = $2 WHERE approval_id = $1', [pending.approvalId, needsChange ? 'SUPERSEDED' : 'NO_LONGER_REQUIRED']);
    approval = null;
  }
  if (needsChange && approval?.status !== 'AWAITING_PATIENT') {
    const approvalId = randomUUID();
    await db.query(`INSERT INTO swagat_review_approvals (approval_id, order_id, review_slot_id, ready_at, status)
      VALUES ($1,$2,$3,$4,'AWAITING_PATIENT')`, [approvalId, orderId, booking.review.slotId, readyAt]);
    approval = { approvalId, status: 'AWAITING_PATIENT' };
  }
  if (blocked || !readyAt || (report.status !== 'DELAYED' && !needsChange)) return;
  const approvalId = needsChange ? approval.approvalId : null;
  const { rowCount } = await db.query(`SELECT 1 FROM swagat_report_delay_notifications WHERE order_id = $1
    AND ready_at = $2 AND ($3::text IS NULL OR approval_id = $3)`, [orderId, readyAt, approvalId]);
  if (rowCount) return;
  const eventId = randomUUID();
  const event = { eventId, type: 'report.delayed', appointmentId: booking.review.appointmentId, patientId: order.patientExternalId,
    occurredAt: new Date().toISOString(), orderId, approvalId, expectedReadyAt: new Date(readyAt).toISOString(), reviewNeedsReschedule: Boolean(needsChange) };
  await db.query('INSERT INTO swagat_events (event_id, payload) VALUES ($1,$2)', [eventId, event]);
  await db.query('INSERT INTO swagat_report_delay_notifications (event_id, order_id, approval_id, review_slot_id, ready_at) VALUES ($1,$2,$3,$4,$5)', [eventId, orderId, approvalId, booking.review.slotId, readyAt]);
}

const reportJoins = `FROM swagat_report_delay_notifications n
      JOIN swagat_diagnostic_orders o ON o.order_id = n.order_id
      JOIN swagat_patients p ON p.patient_id = o.patient_id
      JOIN swagat_reports r ON r.order_id = n.order_id
      JOIN swagat_linked_bookings l ON l.order_id = n.order_id
      JOIN swagat_appointments ap ON ap.appointment_id = l.review_appointment_id
      JOIN swagat_events e ON e.event_id = n.event_id
      LEFT JOIN swagat_review_approvals a ON a.approval_id = n.approval_id
      LEFT JOIN swagat_receipts receipt ON receipt.event_id = n.event_id`;

export function createReportDelayNotifications(pool, reject) {
  async function route(db, eventId) {
    const { rows: [item] } = await db.query(`SELECT n.*, COALESCE(n.claim_until > clock_timestamp(), false) AS claimed, a.status AS approval_status, p.whatsapp_opt_in, p.sms_opt_in, p.mobile,
      r.payload AS report, ap.slot_id AS current_review_slot, ap.status AS review_status, e.payload AS event, receipt.status AS delivery_status
      ${reportJoins}
      WHERE n.event_id = $1`, [eventId]);
    if (!item) reject(404, 'NOT_FOUND', 'Record unavailable.');
    const readyAt = item.report.actualReadyAt ?? item.report.expectedReadyAt;
    const stale = item.review_status === 'CANCELLED' || item.current_review_slot !== item.review_slot_id || !readyAt || Date.parse(readyAt) !== Date.parse(item.ready_at) ||
      ['CANCELLED','REQUIRES_STAFF_REVIEW'].includes(item.report.status) || (item.approval_id ? item.approval_status !== 'AWAITING_PATIENT' : item.report.status !== 'DELAYED');
    const finished = ['SENT','DELIVERED','READ'].includes(item.delivery_status) || item.callback_case_id;
    const channel = stale || finished ? 'NONE' : item.whatsapp_opt_in ? 'WHATSAPP' : item.sms_opt_in ? 'SMS' : 'CALLBACK';
    return { item, response: { channel, recipient: ['WHATSAPP','SMS'].includes(channel) ? item.mobile : null,
      callbackCaseId: item.callback_case_id, reason: stale ? 'STALE' : finished ? 'ALREADY_HANDLED' : null } };
  }
  return {
    async pendingReports() {
      const { rows } = await pool.query(`SELECT e.payload ${reportJoins}
        WHERE e.payload->>'type' = 'report.delayed'
          AND n.callback_case_id IS NULL AND (receipt.status IS NULL OR receipt.status = 'FAILED')
          AND (n.claim_until IS NULL OR n.claim_until <= now())
          AND ap.status <> 'CANCELLED' AND ap.slot_id = n.review_slot_id
          AND COALESCE(r.payload->>'actualReadyAt', r.payload->>'expectedReadyAt')::timestamptz = n.ready_at
          AND r.payload->>'status' NOT IN ('CANCELLED','REQUIRES_STAFF_REVIEW')
          AND CASE WHEN n.approval_id IS NULL THEN r.payload->>'status' = 'DELAYED' ELSE a.status = 'AWAITING_PATIENT' END
        ORDER BY e.sequence LIMIT 25`);
      return rows.map(row => row.payload);
    },
    async getReportDelayRoute({ params }) { return (await route(pool, params.eventId)).response; },
    async claimReportDelay({ params, url }) {
      return transaction(pool, async db => {
        await db.query('SELECT order_id FROM swagat_diagnostic_orders WHERE order_id = (SELECT order_id FROM swagat_report_delay_notifications WHERE event_id = $1) FOR UPDATE', [params.eventId]);
        await db.query('SELECT event_id FROM swagat_report_delay_notifications WHERE event_id = $1 FOR UPDATE', [params.eventId]);
        const { item, response } = await route(db, params.eventId);
        if (response.channel === 'NONE') return response;
        if (item.claimed) return { channel: 'NONE', recipient: null, callbackCaseId: null, reason: 'IN_PROGRESS' };
        const permanent = response.channel === 'WHATSAPP' && url.searchParams.get('dispatch') === 'meta';
        await db.query(`UPDATE swagat_report_delay_notifications
          SET claim_until = CASE WHEN $2 THEN 'infinity'::timestamptz ELSE now() + interval '5 minutes' END
          WHERE event_id = $1`, [params.eventId, permanent]);
        return response;
      });
    },
    async createReportDelayCallback({ params }) {
      return transaction(pool, async db => {
        await db.query('SELECT order_id FROM swagat_diagnostic_orders WHERE order_id = (SELECT order_id FROM swagat_report_delay_notifications WHERE event_id = $1) FOR UPDATE', [params.eventId]);
        await db.query('SELECT event_id FROM swagat_report_delay_notifications WHERE event_id = $1 FOR UPDATE', [params.eventId]);
        const { item, response } = await route(db, params.eventId);
        if (item.callback_case_id) return { caseId: item.callback_case_id };
        if (response.channel === 'NONE') reject(409, 'NOTIFICATION_INACTIVE', 'No callback is required for this notification.');
        // Staff may also take over a failed or unavailable messaging channel.
        const caseId = randomUUID();
        await db.query(`INSERT INTO swagat_escalations (case_id, summary, priority, call_id, status, assignee_id)
          VALUES ($1,$2,'ROUTINE',$3,'OPEN',NULL)`, [caseId, `Contact verified patient ${item.event.patientId} regarding diagnostic scheduling update ${item.order_id}.`, 'report-delay:' + params.eventId]);
        await db.query('UPDATE swagat_report_delay_notifications SET callback_case_id = $2 WHERE event_id = $1', [params.eventId, caseId]);
        return { caseId };
      });
    },
    async getCallbackContact({ params, actor }) {
      const { rows: [contact] } = await pool.query(`SELECT p.mobile AS recipient, followup.delay_event_id FROM swagat_escalations e
        JOIN (
          SELECT callback_case_id AS case_id, order_id, event_id AS delay_event_id FROM swagat_report_delay_notifications WHERE callback_case_id IS NOT NULL
          UNION ALL SELECT case_id, order_id, NULL::text FROM swagat_diagnostic_cancellation_followups WHERE active
        ) followup ON followup.case_id = e.case_id
        JOIN swagat_diagnostic_orders o ON o.order_id = followup.order_id
        JOIN swagat_patients p ON p.patient_id = o.patient_id
        WHERE e.case_id = $1 AND e.assignee_id = $2 AND e.status IN ('ASSIGNED','ACCEPTED')`, [params.caseId, actor.id]);
      if (!contact) reject(404, 'NOT_FOUND', 'Record unavailable.');
      if (contact.delay_event_id && (await route(pool, contact.delay_event_id)).response.reason === 'STALE') reject(404, 'NOT_FOUND', 'Record unavailable.');
      return { recipient: contact.recipient };
    },
    async getMessagingConsent({ actor }) {
      const { rows: [consent] } = await pool.query('SELECT whatsapp_opt_in AS "whatsappOptIn", sms_opt_in AS "smsOptIn" FROM swagat_patients WHERE patient_id = $1', [actor.id]);
      return consent;
    },
    async updateMessagingConsent({ actor, body }) {
      const { rows: [consent] } = await pool.query('UPDATE swagat_patients SET whatsapp_opt_in = $2, sms_opt_in = $3 WHERE patient_id = $1 RETURNING whatsapp_opt_in AS "whatsappOptIn", sms_opt_in AS "smsOptIn"', [actor.id, body.whatsappOptIn, body.smsOptIn]);
      return consent;
    },
  };
}
