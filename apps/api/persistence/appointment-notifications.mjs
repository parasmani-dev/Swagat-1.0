import { transaction } from '../hospital/synthetic-adapter.mjs';

const appointmentTypes = "('appointment.confirmed','appointment.rescheduled','appointment.cancelled')";
const superseded = `EXISTS (SELECT 1 FROM swagat_events newer WHERE newer.payload->>'appointmentId' = e.payload->>'appointmentId'
        AND newer.sequence > e.sequence AND newer.payload->>'type' IN ${appointmentTypes})`;
const appointmentJoins = `FROM swagat_events e LEFT JOIN swagat_appointments a ON a.appointment_id = e.payload->>'appointmentId'
      LEFT JOIN swagat_patients p ON p.patient_id = e.payload->>'patientId'
      LEFT JOIN swagat_receipts receipt ON receipt.event_id = e.event_id
      LEFT JOIN swagat_appointment_notification_claims c ON c.event_id = e.event_id`;

export function createAppointmentNotifications(pool, reject) {
  async function resolveRoute(db, eventId) {
    const { rows: [item] } = await db.query(`SELECT e.payload, a.status AS appointment_status, p.whatsapp_opt_in, p.mobile,
      receipt.status AS receipt_status, COALESCE(c.claim_until > clock_timestamp(), false) AS claimed,
      ${superseded} AS superseded
      ${appointmentJoins}
      WHERE e.event_id = $1 AND e.payload->>'type' IN ${appointmentTypes}`, [eventId]);
    if (!item) reject(404, 'NOT_FOUND', 'Record unavailable.');
    let reason = null;
    if (['SENT','DELIVERED','READ'].includes(item.receipt_status)) reason = 'ALREADY_HANDLED';
    else if (item.superseded || !item.appointment_status || (item.payload.type === 'appointment.cancelled' ? item.appointment_status !== 'CANCELLED' : item.appointment_status !== 'CONFIRMED')) reason = 'STALE';
    else if (!item.whatsapp_opt_in) reason = 'NO_WHATSAPP_OPT_IN';
    return { item, response: { channel: reason ? 'NONE' : 'WHATSAPP', recipient: reason ? null : item.mobile, reason } };
  }
  return {
    async pendingAppointments() {
      const { rows } = await pool.query(`SELECT e.payload ${appointmentJoins}
        WHERE e.payload->>'type' IN ${appointmentTypes}
          AND p.whatsapp_opt_in AND (receipt.status IS NULL OR receipt.status = 'FAILED')
          AND (c.claim_until IS NULL OR c.claim_until <= now())
          AND a.status = CASE WHEN e.payload->>'type' = 'appointment.cancelled' THEN 'CANCELLED' ELSE 'CONFIRMED' END
          AND NOT ${superseded}
        ORDER BY e.sequence LIMIT 25`);
      return rows.map(row => row.payload);
    },
    async getAppointmentNotificationRoute({ params }) { return (await resolveRoute(pool, params.eventId)).response; },
    async claimAppointmentNotification({ params, url }) {
      return transaction(pool, async db => {
        await db.query('SELECT event_id FROM swagat_events WHERE event_id = $1 FOR UPDATE', [params.eventId]);
        const { item, response } = await resolveRoute(db, params.eventId);
        if (response.channel === 'NONE') return response;
        if (item.claimed) return { channel: 'NONE', recipient: null, reason: 'IN_PROGRESS' };
        // An uncertain Meta response must not turn into a second provider send after a lease expires.
        const permanent = url.searchParams.get('dispatch') === 'meta';
        await db.query(`INSERT INTO swagat_appointment_notification_claims (event_id, claim_until)
          VALUES ($1, CASE WHEN $2 THEN 'infinity'::timestamptz ELSE now() + interval '5 minutes' END)
          ON CONFLICT (event_id) DO UPDATE SET claim_until = EXCLUDED.claim_until`, [params.eventId, permanent]);
        return response;
      });
    },
  };
}
