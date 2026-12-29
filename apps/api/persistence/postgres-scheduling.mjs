import { readFile } from 'node:fs/promises';
import { slotEligibility, publicSlot } from '../hospital/slot-eligibility.mjs';
import { hashToken } from './postgres-access.mjs';
import { saveMetaDelivery } from './meta-whatsapp-delivery.mjs';
import {transaction} from '../hospital/synthetic-adapter.mjs';
import { diagnosticOrders, diagnosticSlots, scenarios, hospitalFixture } from '../hospital/synthetic-fixtures.mjs';
import { emitAppointmentEvent,patientAllocationConflict } from '../hospital/synthetic-adapter.mjs';
import { reconcileReviewApproval } from '../hospital/report-delay-notifications.mjs';

const appointmentFields = 'appointment_id AS "appointmentId", patient_id AS "patientId", slot_id AS "slotId", status';

export async function createPostgresScheduling(pool, slots, patients, staff, adapter, reject, clock = () => Date.now()) {
  const migration = await readFile(new URL('./001-scheduling.sql', import.meta.url), 'utf8');
  const setup = await pool.connect();
  try {
    await setup.query('BEGIN');
    await setup.query('SELECT pg_advisory_xact_lock(821001)');
    await setup.query(migration);
    await setup.query(await readFile(new URL('./002-access.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./011-voice-pin.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./012-voice-memory.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./013-browser-handoff.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./018-browser-handoff-withdrawal.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./014-pin-enrollment.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./007-hospital-directory.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./010-schedule-allocations.sql', import.meta.url), 'utf8'));
    for (const member of staff) {
      // Retain historical case references when retiring legacy fixture identities.
      await setup.query(`UPDATE swagat_staff SET enabled = false, token_hash = $3
        WHERE token_hash = $1 AND staff_id <> $2`, [hashToken(member.token), member.staffId, hashToken('retired-fixture:' + member.staffId)]);
      await setup.query('INSERT INTO swagat_staff (staff_id, role, token_hash) VALUES ($1, $2, $3) ON CONFLICT (staff_id) DO NOTHING', [member.staffId, member.role, hashToken(member.token)]);
    }
    for (const member of staff) {
      await setup.query('UPDATE swagat_staff SET coverage_departments = $2 WHERE staff_id = $1', [member.staffId, member.coverageDepartmentIds ?? []]);
    }
    await setup.query(await readFile(new URL('./003-diagnostics.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./017-standalone-scan.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./004-report-delay.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./005-cancellation.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./006-appointment-notifications.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./008-meta-whatsapp-delivery.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./009-pending-notifications.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./015-patient-pin.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./019-whatsapp-assistant.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./020-patient-profile.sql', import.meta.url), 'utf8'));
    await setup.query(await readFile(new URL('./021-google-schedule-baseline.sql', import.meta.url), 'utf8'));
    await setup.query('INSERT INTO swagat_slots (slot_id) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING', [[...slots, ...diagnosticSlots].map(slot => slot.slotId)]);
    for (const patient of patients) {
      await setup.query(`INSERT INTO swagat_patients (patient_id, name, mobile, date_of_birth, gender, whatsapp_opt_in)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (patient_id) DO NOTHING`,
      [patient.patientId, patient.name, patient.mobile, patient.dateOfBirth, patient.gender, patient.whatsappOptIn]);
    }
    for (const patient of patients) {
      const history = hospitalFixture.patientHistories.find(h => h.patientId === patient.patientId);
      if (history) await setup.query('INSERT INTO swagat_patient_histories (patient_id, department_id, payload) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [patient.patientId, patient.departmentId, history]);
    }
    // Seed historical scenario reservations without emitting new booking notifications.
    for (const appointment of scenarios.flatMap(scenario => scenario.appointments)) {
      await setup.query('INSERT INTO swagat_appointments (appointment_id, patient_id, slot_id, status) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [appointment.appointmentId, appointment.patientId, appointment.slotId, appointment.status]);
    }
    // Advance the registration sequence beyond all existing and seeded IDs.
    await setup.query('LOCK TABLE swagat_patients IN SHARE ROW EXCLUSIVE MODE');
    await setup.query(`SELECT setval('swagat_patient_ids', GREATEST(
      (SELECT last_value FROM swagat_patient_ids),
      COALESCE((SELECT MAX(CASE WHEN patient_id ~ '^[0-9]+$' THEN patient_id::bigint END) FROM swagat_patients), 0)
    ), true)`);
    for (const order of diagnosticOrders) {
      await setup.query('INSERT INTO swagat_diagnostic_orders VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [order.externalId, order.patientExternalId, order]);
      await setup.query('INSERT INTO swagat_reports VALUES ($1,$2) ON CONFLICT DO NOTHING', [order.externalId, { orderExternalId: order.externalId, status: 'ORDERED', expectedReadyAt: null, actualReadyAt: null, updatedAt: order.issuedAt, isEstimate: true }]);
    }
    const { rows: existingOrders } = await setup.query(`SELECT o.payload AS order, r.payload AS report, a.appointment_id, a.slot_id
      FROM swagat_diagnostic_orders o JOIN swagat_reports r ON r.order_id = o.order_id
      JOIN swagat_linked_bookings l ON l.order_id = o.order_id JOIN swagat_appointments a ON a.appointment_id = l.review_appointment_id
      WHERE a.status <> 'CANCELLED' AND (r.payload->>'status' = 'DELAYED' OR (r.payload->>'status' = 'READY' AND r.payload->>'actualReadyAt' IS NOT NULL))`);
    for (const row of existingOrders) {
      const slot = [...diagnosticSlots, ...slots].find(item => item.slotId === row.slot_id);
      const readyAt = row.report.actualReadyAt ?? row.report.expectedReadyAt;
      if (slot && Date.parse(readyAt) > Date.parse(slot.startsAt)) {
        await setup.query('SELECT order_id FROM swagat_diagnostic_orders WHERE order_id = $1 FOR UPDATE', [row.order.externalId]);
        // Reread under the order lock in case another API instance updated it.
        const order = await adapter.getOrder(row.order.externalId, setup);
        const report = await adapter.getReportStatus(row.order.externalId, setup);
        const { rows: [review] } = await setup.query(`SELECT a.appointment_id AS "appointmentId", a.slot_id AS "slotId", a.status FROM swagat_linked_bookings l JOIN swagat_appointments a ON a.appointment_id = l.review_appointment_id WHERE l.order_id = $1`, [order.externalId]);
        const currentSlot = [...diagnosticSlots, ...slots].find(item => item.slotId === review.slotId);
        if (review.status !== 'CANCELLED' && currentSlot && Date.parse(report.actualReadyAt ?? report.expectedReadyAt) > Date.parse(currentSlot.startsAt)) await reconcileReviewApproval(setup, order, report, { review }, currentSlot.startsAt);
      }
    }
    await setup.query('COMMIT');
  } catch (error) {
    await setup.query('ROLLBACK');
    throw error;
  } finally {
    setup.release();
  }

  async function ownAppointment(db, id, actor, lock = false) {
    const { rows } = await db.query(`SELECT ${appointmentFields} FROM swagat_appointments
      WHERE appointment_id = $1 AND patient_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, actor.id]);
    if (!rows.length) reject(404, 'NOT_FOUND', 'Record unavailable.');
    return rows[0];
  }

  async function saveAppointment({ request, actor, body, params, operation }) {
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || !key.trim() || key.length > 200) {
      reject(400, 'REQUEST_KEY_REQUIRED', 'Supply an Idempotency-Key header of up to 200 characters.');
    }
    const scope = JSON.stringify([actor.id, operation, params.appointmentId, key]);
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      // The unique key serializes concurrent retries, even across API processes.
      await db.query('INSERT INTO swagat_booking_requests (scope, slot_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [scope, body.slotId]);
      const { rows: [previous] } = await db.query('SELECT slot_id, result FROM swagat_booking_requests WHERE scope = $1 FOR UPDATE', [scope]);
      if (previous.slot_id !== body.slotId) reject(409, 'REQUEST_KEY_REUSED', 'Use a fresh key for a different slot.');
      if (previous.result) {
        await db.query('COMMIT');
        return previous.result;
      }
      const reschedule = operation === 'rescheduleAppointment';
      const existing = reschedule ? await ownAppointment(db, params.appointmentId, actor, true) : null;
      if (existing) {
        if (existing.status === 'CANCELLED') reject(409, 'APPOINTMENT_CANCELLED', 'A cancelled appointment cannot be rescheduled. Book a new appointment.');
        const { rowCount } = await db.query('SELECT 1 FROM swagat_linked_bookings WHERE scan_appointment_id = $1 OR review_appointment_id = $1', [existing.appointmentId]);
        if (rowCount) reject(409, 'LINKED_APPOINTMENT', 'Use the diagnostic review rescheduling workflow.');
      }
      const slot = slots.find(item => item.slotId === body.slotId);
      if (slot?.departmentId === 'emergency-doctors') reject(409, 'SLOT_UNAVAILABLE', 'Emergency duty shifts cannot be booked.');
      if (slotEligibility(slot, clock()) !== 'available') reject(409, 'SLOT_UNAVAILABLE', 'Choose another slot.');
      if(existing){
        const original=slots.find(item=>item.slotId===existing.slotId);
        if(!original || original.doctorId!==slot.doctorId || original.serviceId!==slot.serviceId)reject(409,'DOCTOR_MISMATCH','Choose a new time with the same doctor and service.');
      }
      const result = {
        appointmentId: existing?.appointmentId ?? null, patientId: actor.id,
        slotId: body.slotId, status: existing?.status ?? 'CONFIRMED',
      };
      if (reschedule) {
        const {rows:[target]}=await db.query('SELECT allocation_status FROM swagat_slots WHERE slot_id=$1 FOR UPDATE',[body.slotId]);
        if(target?.allocation_status!=='available')reject(409,'SLOT_UNAVAILABLE','This slot is allocated or blocked. Choose another.');
        if(await patientAllocationConflict(db,actor.id,[slot],[...slots,...diagnosticSlots]))reject(409,'PATIENT_OVERLAP','The patient has an overlapping external allocation.');
        await db.query('UPDATE swagat_appointments SET slot_id = $1 WHERE appointment_id = $2', [body.slotId, result.appointmentId]);
      } else {
        const outcome = await adapter.createBooking({ idempotencyKey: scope, patientExternalId: actor.id, items: [{
          slotExternalId: slot.slotId, serviceExternalId: slot.serviceId??'consultation', resourceExternalIds: [slot.doctorId],
          startsAt: slot.startsAt, endsAt: slot.endsAt,
        }] }, db);
        if (outcome.state !== 'confirmed') reject(409, outcome.failureCode ?? 'BOOKING_CONFLICT', outcome.failureMessage ?? 'Booking unavailable.');
        result.appointmentId = outcome.savedBookings[0].bookingRef;
      }
      if (reschedule && existing.slotId !== body.slotId) await emitAppointmentEvent(db, result, 'appointment.rescheduled');
      await db.query('UPDATE swagat_booking_requests SET result = $1 WHERE scope = $2', [result, scope]);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      if (error.code === '23505' && error.constraint === 'swagat_appointments_slot_id_key') {
        reject(409, 'SLOT_UNAVAILABLE', 'Choose another slot.');
      }
      if (error.code === '40P01') reject(409, 'BOOKING_CONFLICT', 'Retry the booking.');
      throw error;
    } finally {
      db.release();
    }
  }

  return {
    async registerPatient({ body, db = pool }) {
      try {
        const { rows } = await db.query(`INSERT INTO swagat_patients (name, mobile, date_of_birth, gender)
          VALUES ($1, $2, $3, $4) RETURNING patient_id AS "patientId", name`,
        [body.name, body.mobile, body.dateOfBirth, body.gender]);
        return rows[0];
      } catch (error) {
        if (error.code === '23505') reject(409, 'POSSIBLE_DUPLICATE', 'Use returning-patient or staff support.');
        throw error;
      }
    },
    async getNotificationConsent({ params }) {
      const { rows } = await pool.query('SELECT whatsapp_opt_in AS "whatsappOptIn" FROM swagat_patients WHERE patient_id = $1', [params.patientId]);
      if (!rows.length) reject(404, 'NOT_FOUND', 'Record unavailable.');
      return rows[0];
    },
    async listSlots({ url }) {
      const {rows:reserved}=await pool.query("SELECT slot_id FROM swagat_slots WHERE allocation_status<>'available'");
      const { rows } = await pool.query("SELECT slot_id FROM swagat_appointments WHERE status <> 'CANCELLED'");
      const occupied = new Set([...rows,...reserved].map(row => row.slot_id));
      return slots.filter(slot => slotEligibility(slot, clock()) === 'available' && !occupied.has(slot.slotId) &&
        (!url.searchParams.has('doctorId') || slot.doctorId === url.searchParams.get('doctorId'))).map(publicSlot);
    },
    async listAppointments({ actor }) {
      const { rows } = await pool.query(`SELECT a.appointment_id AS "appointmentId", a.patient_id AS "patientId", a.slot_id AS "slotId", a.status,
        l.order_id AS "diagnosticOrderId", CASE WHEN l.scan_appointment_id = a.appointment_id THEN 'SCAN' WHEN l.review_appointment_id = a.appointment_id THEN 'REVIEW' ELSE 'CONSULTATION' END AS kind
        FROM swagat_appointments a LEFT JOIN swagat_linked_bookings l ON a.appointment_id IN (l.scan_appointment_id, l.review_appointment_id)
        WHERE a.patient_id = $1 ORDER BY a.appointment_id`, [actor.id]);
      const allSlots = new Map([...slots, ...diagnosticSlots].map(slot => [slot.slotId, slot]));
      return rows.map(row => {
        const { slotId, doctorId, startsAt, endsAt } = allSlots.get(row.slotId);
        return { ...row, slot: { slotId, doctorId, startsAt, endsAt } };
      });
    },
    async cancelAppointment({ request, actor, params, body }) {
      const key = request.headers['idempotency-key'];
      if (typeof key !== 'string' || !key.trim() || key.length > 200) reject(400, 'REQUEST_KEY_REQUIRED', 'Supply an Idempotency-Key.');
      const scope = JSON.stringify([actor.id, 'cancelAppointment', params.appointmentId, key]);
      const fingerprint = JSON.stringify({ reason: body.reason ?? null, ...(body.expectedSlotId ? { expectedSlotId: body.expectedSlotId } : {}) });
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        await db.query('INSERT INTO swagat_booking_requests (scope, slot_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [scope, fingerprint]);
        const { rows: [previous] } = await db.query('SELECT slot_id, result FROM swagat_booking_requests WHERE scope = $1 FOR UPDATE', [scope]);
        if (previous.slot_id !== fingerprint) reject(409, 'REQUEST_KEY_REUSED', 'Use a fresh key for different cancellation details.');
        if (previous.result) { await db.query('COMMIT'); return previous.result; }
        const appointment = await ownAppointment(db, params.appointmentId, actor, true);
        const { rowCount } = await db.query('SELECT 1 FROM swagat_linked_bookings WHERE scan_appointment_id = $1 OR review_appointment_id = $1', [appointment.appointmentId]);
        if (rowCount) reject(409, 'LINKED_APPOINTMENT', 'Select which diagnostic appointment to cancel.');
        if (body.expectedSlotId && body.expectedSlotId !== appointment.slotId) reject(409, 'APPOINTMENT_CHANGED', 'Refresh the appointment and confirm cancellation again.');
        const result = { ...appointment, status: 'CANCELLED' };
        if (appointment.status !== 'CANCELLED') {
          const slot = slots.find(item => item.slotId === appointment.slotId);
          if (!slot || Date.parse(slot.startsAt) <= clock()) reject(409, 'APPOINTMENT_STARTED', 'Contact hospital staff to cancel this appointment.');
          const outcome = await adapter.cancelBooking(appointment.appointmentId, body.reason ?? 'Patient confirmed cancellation', db);
          if (!outcome.cancelled) reject(409, 'CANCELLATION_CONFLICT', 'Contact hospital staff for assistance.');
        }
        await db.query('UPDATE swagat_booking_requests SET result = $2 WHERE scope = $1', [scope, result]);
        await db.query('COMMIT');
        return result;
      } catch (error) {
        await db.query('ROLLBACK');
        if (error.code === '40P01') reject(409, 'BOOKING_CONFLICT', 'Retry the cancellation.');
        throw error;
      } finally { db.release(); }
    },
    bookAppointment: saveAppointment,
    rescheduleAppointment: saveAppointment,
    getAppointment: ({ params, actor }) => ownAppointment(pool, params.appointmentId, actor),
    async listNotificationEvents() {
      const { rows } = await pool.query("SELECT payload FROM swagat_events WHERE payload->>'type' IN ('appointment.confirmed','appointment.rescheduled','appointment.cancelled','report.delayed') ORDER BY sequence");
      return rows.map(row => row.payload);
    },
    async getNotificationRecipient({ params }) {
      const { rows } = await pool.query('SELECT CASE WHEN whatsapp_opt_in THEN mobile ELSE NULL END AS recipient FROM swagat_patients WHERE patient_id = $1', [params.patientId]);
      if (!rows.length) reject(404, 'NOT_FOUND', 'Record unavailable.');
      return rows[0];
    },
    async updateNotificationConsent({ params, actor, body }) {
      if (actor.id !== params.patientId) reject(404, 'NOT_FOUND', 'Record unavailable.');
      const { rows } = await pool.query('UPDATE swagat_patients SET whatsapp_opt_in = $2 WHERE patient_id = $1 RETURNING whatsapp_opt_in AS "whatsappOptIn"', [actor.id, body.whatsappOptIn]);
      if (!rows.length) reject(404, 'NOT_FOUND', 'Record unavailable.');
      return rows[0];
    },
    async recordNotificationDelivery({ body }) {
      try {
        if(body.messageId)return await transaction(pool,db=>saveMetaDelivery(db,body));
        return await transaction(pool, async db => {
          const { rows } = await db.query(`INSERT INTO swagat_receipts (event_id, status) VALUES ($1, $2)
            ON CONFLICT (event_id) DO UPDATE SET status = CASE WHEN swagat_receipts.status IN ('DELIVERED','READ')
            THEN swagat_receipts.status ELSE EXCLUDED.status END RETURNING event_id AS "eventId", status`, [body.eventId, body.status]);
          // An explicitly rejected send can be retried after a short backoff.
          if (body.status === 'FAILED' && rows[0].status === 'FAILED') {
            await db.query("UPDATE swagat_appointment_notification_claims SET claim_until=now()+interval '30 seconds' WHERE event_id=$1", [body.eventId]);
            await db.query("UPDATE swagat_report_delay_notifications SET claim_until=now()+interval '30 seconds' WHERE event_id=$1 AND callback_case_id IS NULL", [body.eventId]);
          }
          return rows[0];
        });
      } catch (error) {
        if (error.code === '23503') reject(404, 'NOT_FOUND', 'Event unavailable.');
        throw error;
      }
    },
  };
}
