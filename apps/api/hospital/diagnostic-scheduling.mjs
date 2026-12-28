import { randomUUID } from 'node:crypto';
import { slotEligibility } from './slot-eligibility.mjs';
import { emitAppointmentEvent, transaction,patientAllocationConflict } from './synthetic-adapter.mjs';
import { currentReviewApproval, reconcileReviewApproval } from './report-delay-notifications.mjs';

const appointmentFields = 'appointment_id AS "appointmentId", patient_id AS "patientId", slot_id AS "slotId", status';
const slotItem = slot => ({ slotExternalId: slot.slotId, serviceExternalId: slot.serviceId, resourceExternalIds: [slot.doctorId], startsAt: slot.startsAt, endsAt: slot.endsAt });

export function createDiagnosticScheduling(pool, adapter, slots, reject, clock = () => Date.now(), consultations = []) {
  const byId = new Map([...slots, ...consultations].map(slot => [slot.slotId, slot]));
  const consultationIds = new Set(consultations.map(slot => slot.slotId));
  const reportTime = (scan, order) => Date.parse(scan.endsAt) + (order.reportTurnaroundMinutes ?? 60) * 60000;
  const fits = (scan, review, order) => scan.startsAt.slice(0, 10) === review.startsAt.slice(0, 10)
    && reportTime(scan, order) + (order.reviewBufferMinutes ?? 10) * 60000 <= Date.parse(review.startsAt);
  async function occupiedTimes(db, actor, excludeId = null) {
    const { rows } = await db.query(`SELECT slot_id FROM swagat_appointments WHERE patient_id = $1 AND status <> 'CANCELLED'
      AND appointment_id IS DISTINCT FROM $2
      UNION SELECT slot_id FROM swagat_slots WHERE allocated_patient_id=$1 AND allocation_status='booked'`, [actor.id, excludeId]);
    const occupied = rows.map(row => byId.get(row.slot_id)).filter(Boolean);
    return slot => occupied.some(item => Date.parse(item.startsAt) < Date.parse(slot.endsAt)
      && Date.parse(item.endsAt) > Date.parse(slot.startsAt));
  }

  async function existingReview(db, actor, appointmentId, lock = false) {
    const { rows: [appointment] } = await db.query(`SELECT ${appointmentFields} FROM swagat_appointments
      WHERE appointment_id = $1 AND patient_id = $2 AND status = 'CONFIRMED'
      AND NOT EXISTS (SELECT 1 FROM swagat_linked_bookings WHERE review_appointment_id = $1 OR scan_appointment_id = $1)
      ${lock ? 'FOR UPDATE' : ''}`, [appointmentId, actor.id]);
    const slot = byId.get(appointment?.slotId);
    if (!slot || !consultationIds.has(slot.slotId) || slotEligibility(slot, clock()) !== 'available') {
      reject(404, 'NOT_FOUND', 'No eligible appointment found.');
    }
    return { appointment, slot };
  }
  function slotOf(id, service) {
    const slot = byId.get(id);
    if (!slot || slot.serviceId !== service) reject(400, 'INVALID_SLOT', 'Select a slot for the required service.');
    return slot;
  }
  function requestScope(request, actor, operation, orderId) {
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || !key.trim() || key.length > 200) reject(400, 'REQUEST_KEY_REQUIRED', 'Supply an Idempotency-Key.');
    return JSON.stringify([actor.id, operation, orderId, key]);
  }
  async function orderFor(db, orderId, actor, lock = false) {
    if (lock) await db.query('SELECT order_id FROM swagat_diagnostic_orders WHERE order_id = $1 FOR UPDATE', [orderId]);
    const order = await adapter.getOrder(orderId, db);
    if (!order || (actor.role === 'patient' && order.patientExternalId !== actor.id)) reject(404, 'NOT_FOUND', 'Record unavailable.');
    return order;
  }
  async function linked(db, orderId) {
    const { rows: [link] } = await db.query('SELECT * FROM swagat_linked_bookings WHERE order_id = $1', [orderId]);
    if (!link) return null;
    const { rows } = await db.query(`SELECT ${appointmentFields} FROM swagat_appointments WHERE appointment_id IN ($1,$2)`, [link.scan_appointment_id, link.review_appointment_id]);
    return { scan: rows.find(row => row.appointmentId === link.scan_appointment_id), review: rows.find(row => row.appointmentId === link.review_appointment_id) ?? null };
  }
  async function details(db, order) {
    const report = await adapter.getReportStatus(order.externalId, db);
    const booking = await linked(db, order.externalId);
    const readyAt = report.actualReadyAt ?? report.expectedReadyAt;
    const { rows: [followup] } = await db.query('SELECT case_id, active FROM swagat_diagnostic_cancellation_followups WHERE order_id = $1', [order.externalId]);
    const requiresStaffFollowUp = Boolean(followup?.active || (booking?.review && booking.review.status !== 'CANCELLED' && ['CANCELLED', 'REQUIRES_STAFF_REVIEW'].includes(report.status)));
    const reviewNeedsReschedule = Boolean(booking?.review && booking.review.status !== 'CANCELLED' && booking.scan.status !== 'CANCELLED' &&
      (['CANCELLED', 'REQUIRES_STAFF_REVIEW'].includes(report.status) || !readyAt || Date.parse(readyAt) + (order.reviewBufferMinutes ?? 0) * 60000 > Date.parse(byId.get(booking.review.slotId).startsAt)));
    return { orderId: order.externalId, patientId: order.patientExternalId, report, scan: booking?.scan ?? null, review: booking?.review ?? null, reviewNeedsReschedule, requiresStaffFollowUp, staffFollowUpCaseId: followup?.case_id ?? null, reviewApproval: await currentReviewApproval(db, order.externalId) };
  }
  async function storeReport(db, orderId, report) {
    await db.query('UPDATE swagat_reports SET payload = $2 WHERE order_id = $1', [orderId, report]);
  }
  async function once(db, scope, payload, callback) {
    const fingerprint = JSON.stringify(payload);
    await db.query('INSERT INTO swagat_booking_requests (scope, slot_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [scope, fingerprint]);
    const { rows: [previous] } = await db.query('SELECT slot_id, result FROM swagat_booking_requests WHERE scope = $1 FOR UPDATE', [scope]);
    if (previous.slot_id !== fingerprint) reject(409, 'REQUEST_KEY_REUSED', 'Use a fresh key for different booking details.');
    if (previous.result) return previous.result;
    const result = await callback();
    await db.query('UPDATE swagat_booking_requests SET result = $2 WHERE scope = $1', [scope, result]);
    return result;
  }
  return {
    async visitOptions({ actor, params, appointmentId }) {
      const record = await orderFor(pool, params.orderId, actor);
      const order = { ...record, ...await details(pool, record) };
      if (order.requiresStaffFollowUp || order.scan?.status === 'CANCELLED' || order.review?.status === 'CANCELLED') return [];
      const available = await this.listDiagnosticSlots({ actor, params });
      let reviews = available.filter(slot => slot.serviceId === 'review').sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
      const day = slot => slot.startsAt.slice(0, 10);
      if (appointmentId) {
        if (order.scan || order.report.status !== 'ORDERED') return [];
        const { slot: review } = await existingReview(pool, actor, appointmentId);
        const overlaps = await occupiedTimes(pool, actor);
        return available.filter(scan => scan.serviceId === 'scan' && fits(scan, review, order) && !overlaps(scan))
          .sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt))
          .map(scan => ({ scan, review, existingAppointmentId: appointmentId, expectedReadyAt: new Date(reportTime(scan, order)).toISOString() }));
      }
      if (order.scan) {
        const ready = Date.parse(order.report.actualReadyAt ?? order.report.expectedReadyAt);
        const scan = byId.get(order.scan.slotId);
        const original = byId.get(order.review?.slotId);
        const overlaps = await occupiedTimes(pool, actor, order.review?.appointmentId);
        if (original && !original.serviceId) {
          const { rows } = await pool.query("SELECT slot_id FROM swagat_appointments WHERE status <> 'CANCELLED'");
          const taken = new Set(rows.map(row => row.slot_id));
          const availableIds = new Set((await pool.query("SELECT slot_id FROM swagat_slots WHERE allocation_status='available'")).rows.map(row => row.slot_id));
          reviews = consultations.filter(slot => availableIds.has(slot.slotId) && slot.doctorId === original.doctorId && !taken.has(slot.slotId)
            && slotEligibility(slot, clock()) === 'available')
            .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
        }
        return reviews.filter(review => !overlaps(review) && Date.parse(review.startsAt) >= ready + (order.reviewBufferMinutes ?? 10) * 60000)
          .sort((a, b) => Number(day(b) === day(scan)) - Number(day(a) === day(scan)))
          .map(review => ({ scan, review, originalReview: original, expectedReadyAt: new Date(ready).toISOString(),
            approvalId: order.reviewApproval?.status === 'AWAITING_PATIENT' ? order.reviewApproval.approvalId : undefined }));
      }
      // Synthetic hospital assumption: one hour for processing after the scan.
      const scans = available.filter(slot => slot.serviceId === 'scan').sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt));
      const options = [];
      for (const review of reviews) {
        const scan = scans.find(item => fits(item, review, order));
        if (scan) options.push({ scan, review, expectedReadyAt: new Date(reportTime(scan, order)).toISOString() });
      }
      return options;
    },
    async listDiagnosticOrders({ actor }) {
      return transaction(pool, async db => {
        const { rows } = await db.query('SELECT payload FROM swagat_diagnostic_orders WHERE patient_id = $1 ORDER BY order_id FOR SHARE', [actor.id]);
        const result = [];
        for (const row of rows) result.push(await details(db, row.payload));
        return result;
      });
    },
    async getDiagnosticOrder({ actor, params }) {
      return transaction(pool, async db => details(db, await orderFor(db, params.orderId, actor, true)));
    },
    async listDiagnosticSlots({ actor, params }) {
      return transaction(pool, async db => {
        const order = await orderFor(db, params.orderId, actor, true);
        const { rows } = await db.query("SELECT slot_id FROM swagat_appointments WHERE status <> 'CANCELLED'");
        const occupied = new Set(rows.map(row => row.slot_id));
        const {rows:reserved}=await db.query("SELECT slot_id FROM swagat_slots WHERE allocation_status<>'available'");
        for(const row of reserved)occupied.add(row.slot_id);
        const report = await adapter.getReportStatus(order.externalId, db);
        if (['CANCELLED', 'REQUIRES_STAFF_REVIEW'].includes(report.status)) return [];
        const booking = await linked(db, order.externalId);
        const available = slots.filter(slot => slot.departmentId !== 'emergency-doctors' &&
          slotEligibility(slot, clock()) === 'available' && !occupied.has(slot.slotId));
        if (booking && (booking.scan.status === 'CANCELLED' || booking.review?.status === 'CANCELLED')) return [];
        if (!booking) return available.filter(slot => [order.serviceExternalId, order.relatedReviewServiceExternalId].includes(slot.serviceId));
        const readyAt = report.actualReadyAt ?? report.expectedReadyAt;
        if (!readyAt) return [];
        return available.filter(slot => slot.serviceId === order.relatedReviewServiceExternalId && Date.parse(slot.startsAt) >= Date.parse(readyAt));
      });
    },
    async bookDiagnostic({ request, actor, params, body }) {
      const scope = requestScope(request, actor, 'bookDiagnostic', params.orderId);
      return transaction(pool, async db => {
        const order = await orderFor(db, params.orderId, actor, true);
        return once(db, scope, { scanSlotId: body.scanSlotId, reviewSlotId: body.reviewSlotId, expectedReadyAt: body.expectedReadyAt,
          ...(body.existingAppointmentId && { existingAppointmentId: body.existingAppointmentId }) }, async () => {
          const booking = await linked(db, order.externalId);
          if (booking) {
            if (booking.review || !body.reviewSlotId || body.existingAppointmentId || body.scanSlotId !== booking.scan.slotId) {
              reject(409, 'ORDER_ALREADY_BOOKED', 'This order already has appointments.');
            }
            const report = await adapter.getReportStatus(order.externalId, db);
            if (booking.scan.status === 'CANCELLED' || ['CANCELLED', 'REQUIRES_STAFF_REVIEW'].includes(report.status)) {
              reject(409, 'REPORT_STATE_CONFLICT', 'Contact staff about this scan.');
            }
            const review = slotOf(body.reviewSlotId, order.relatedReviewServiceExternalId);
            const ready = Date.parse(report.actualReadyAt ?? report.expectedReadyAt);
            if (!Number.isFinite(ready) || ready !== Date.parse(body.expectedReadyAt)
                || Date.parse(review.startsAt) < ready + (order.reviewBufferMinutes ?? 10) * 60000) {
              reject(409, 'REPORT_TIMING_CONFLICT', 'Check the current report estimate and choose a new review.');
            }
            if ((await occupiedTimes(db, actor))(review)) reject(409, 'PATIENT_OVERLAP', 'Another appointment overlaps this review.');
            const outcome = await adapter.createBooking({ idempotencyKey: scope, patientExternalId: actor.id,
              items: [slotItem(review)] }, db);
            if (outcome.state !== 'confirmed') reject(409, outcome.failureCode ?? 'BOOKING_CONFLICT', 'This review is unavailable.');
            await db.query('UPDATE swagat_linked_bookings SET review_appointment_id = $2 WHERE order_id = $1',
              [order.externalId, outcome.savedBookings[0].bookingRef]);
            return details(db, order);
          }
          const scan = slotOf(body.scanSlotId, order.serviceExternalId);
          if (Boolean(body.reviewSlotId) !== Boolean(body.expectedReadyAt) || (body.existingAppointmentId && !body.reviewSlotId)) {
            reject(400, 'INVALID_INPUT', 'Supply the review slot and report estimate together.');
          }
          const existing = body.existingAppointmentId && await existingReview(db, actor, body.existingAppointmentId, true);
          const review = existing ? existing.slot : body.reviewSlotId ? slotOf(body.reviewSlotId, order.relatedReviewServiceExternalId) : null;
          const expected = review ? Date.parse(body.expectedReadyAt) : reportTime(scan, order);
          if (existing && (review.slotId !== body.reviewSlotId || !fits(scan, review, order) || expected !== reportTime(scan, order)
              || (await occupiedTimes(db, actor))(scan))) {
            reject(409, 'APPOINTMENT_CHANGED', 'Refresh the scan options before confirming.');
          }
          if(review && order.reportTurnaroundMinutes!==undefined&&(expected<Date.parse(scan.endsAt)+order.reportTurnaroundMinutes*60000||Date.parse(review.startsAt)<expected+(order.reviewBufferMinutes??0)*60000))reject(409,'REPORT_TIMING_CONFLICT','Review must follow the scan, estimated report turnaround and review buffer.');
          if (review && (expected < Date.parse(scan.endsAt) || expected > Date.parse(review.startsAt))) reject(409, 'REPORT_TIMING_CONFLICT', 'Choose a review after the expected report-ready time.');
          const report = await adapter.getReportStatus(order.externalId, db);
          if (report.status !== 'ORDERED') reject(409, 'REPORT_STATE_CONFLICT', 'This order cannot be booked.');
          const outcome = await adapter.createBooking({ idempotencyKey: scope, patientExternalId: actor.id,
            items: existing || !review ? [slotItem(scan)] : [slotItem(scan), slotItem(review)] }, db);
          if (outcome.state !== 'confirmed') reject(409, outcome.failureCode ?? 'BOOKING_CONFLICT', outcome.failureMessage ?? 'Booking unavailable.');
          const scanBooking = outcome.savedBookings.find(item => item.slotExternalId === scan.slotId);
          const reviewId = existing ? existing.appointment.appointmentId : review ? outcome.savedBookings.find(item => item.slotExternalId === review.slotId).bookingRef : null;
          await db.query('INSERT INTO swagat_linked_bookings VALUES ($1,$2,$3)', [order.externalId, scanBooking.bookingRef, reviewId]);
          await storeReport(db, order.externalId, { ...report, status: 'SCHEDULED', expectedReadyAt: new Date(expected).toISOString(), updatedAt: new Date().toISOString(), isEstimate: true });
          return details(db, order);
        });
      });
    },
    async updateDiagnosticReport({ actor, params, body }) {
      return transaction(pool, async db => {
        const order = await orderFor(db, params.orderId, actor, true);
        const booking = await linked(db, order.externalId);
        if (!booking) reject(409, 'ORDER_NOT_BOOKED', 'Book the diagnostic order first.');
        const previous = await adapter.getReportStatus(order.externalId, db);
        const transitions = {
          SCHEDULED: ['IN_PROGRESS','PROCESSING','DELAYED','READY','REQUIRES_STAFF_REVIEW','CANCELLED'],
          IN_PROGRESS: ['PROCESSING','DELAYED','READY','REQUIRES_STAFF_REVIEW','CANCELLED'],
          PROCESSING: ['DELAYED','READY','REQUIRES_STAFF_REVIEW','CANCELLED'],
          DELAYED: ['DELAYED','PROCESSING','READY','REQUIRES_STAFF_REVIEW','CANCELLED'],
          REQUIRES_STAFF_REVIEW: ['DELAYED','PROCESSING','READY','CANCELLED'],
        };
        if (!transitions[previous.status]?.includes(body.status)) reject(409, 'REPORT_STATE_CONFLICT', 'Invalid report status transition.');
        const scanEnd = Date.parse(byId.get(booking.scan.slotId).endsAt);
        const expected = body.expectedReadyAt ? Date.parse(body.expectedReadyAt) : null;
        const actual = body.actualReadyAt ? Date.parse(body.actualReadyAt) : null;
        if ((expected !== null && expected < scanEnd) || (actual !== null && actual < scanEnd)) reject(400, 'INVALID_REPORT_TIMING', 'Report readiness must follow the scan.');
        if (body.status === 'READY' && actual === null) reject(400, 'INVALID_REPORT_TIMING', 'Supply actualReadyAt when ready.');
        if (body.status !== 'READY' && actual !== null) reject(400, 'INVALID_REPORT_TIMING', 'Actual readiness applies only to ready reports.');
        if (body.status === 'DELAYED' && expected === null) reject(400, 'INVALID_REPORT_TIMING', 'Supply an updated expectedReadyAt.');
        const report = { ...previous, status: body.status,
          expectedReadyAt: expected === null ? previous.expectedReadyAt : new Date(expected).toISOString(),
          actualReadyAt: actual === null ? null : new Date(actual).toISOString(),
          updatedAt: new Date().toISOString(), isEstimate: body.status !== 'READY' };
        if (body.delayReason) report.delayReason = body.delayReason;
        await storeReport(db, order.externalId, report);
        if (booking.review && booking.review.status !== 'CANCELLED' && booking.scan.status !== 'CANCELLED') await reconcileReviewApproval(db, order, report, booking, byId.get(booking.review.slotId).startsAt);
        return details(db, order);
      });
    },
    async cancelDiagnostic({ request, actor, params, body }) {
      const scope = requestScope(request, actor, 'cancelDiagnostic', params.orderId);
      return transaction(pool, async db => {
        const order = await orderFor(db, params.orderId, actor, true);
        return once(db, scope, { scope: body.scope, reason: body.reason ?? null, ...(body.expectedScanSlotId ? { expectedScanSlotId: body.expectedScanSlotId } : {}), ...(body.expectedReviewSlotId ? { expectedReviewSlotId: body.expectedReviewSlotId } : {}) }, async () => {
          const booking = await linked(db, order.externalId);
          if (!booking) reject(409, 'ORDER_NOT_BOOKED', 'Book the diagnostic order first.');
          if (body.scope === 'REVIEW' && !booking.review) reject(409, 'REVIEW_NOT_BOOKED', 'This order has no review.');
          const targets = body.scope === 'BOTH' ? [booking.scan, booking.review].filter(Boolean) : [body.scope === 'SCAN' ? booking.scan : booking.review];
          const active = targets.filter(appointment => appointment.status !== 'CANCELLED');
          for (const appointment of targets) {
            const expected = appointment.appointmentId === booking.scan.appointmentId ? body.expectedScanSlotId : body.expectedReviewSlotId;
            if (expected && expected !== appointment.slotId) reject(409, 'APPOINTMENT_CHANGED', 'Refresh the appointment and confirm cancellation again.');
          }
          const report = await adapter.getReportStatus(order.externalId, db);
          for (const appointment of active) {
            const slot = byId.get(appointment.slotId);
            if (!slot || Date.parse(slot.startsAt) <= clock()) reject(409, 'APPOINTMENT_STARTED', 'Contact hospital staff to cancel this appointment.');
            if (appointment.appointmentId === booking.scan.appointmentId && ['IN_PROGRESS', 'PROCESSING', 'READY', 'REQUIRES_STAFF_REVIEW'].includes(report.status)) {
              reject(409, 'APPOINTMENT_STARTED', 'The diagnostic procedure or report is already in progress or complete. Contact hospital staff.');
            }
          }
          for (const appointment of active) {
            const result = await adapter.cancelBooking(appointment.appointmentId, body.reason ?? 'Patient confirmed cancellation', db, { allowLinked: true });
            if (!result.cancelled) reject(409, 'CANCELLATION_CONFLICT', 'Contact hospital staff for assistance.');
          }
          const updated = await linked(db, order.externalId);
          if (updated.scan.status === 'CANCELLED' && report.status !== 'CANCELLED') {
            await storeReport(db, order.externalId, { ...report, status: 'CANCELLED', updatedAt: new Date().toISOString(), isEstimate: false });
          }
          if (updated.scan.status === 'CANCELLED' || updated.review?.status === 'CANCELLED') {
            await db.query("UPDATE swagat_review_approvals SET status = 'NO_LONGER_REQUIRED' WHERE order_id = $1 AND status = 'AWAITING_PATIENT'", [order.externalId]);
          }
          const needsStaff = updated.scan.status === 'CANCELLED' && updated.review && updated.review.status !== 'CANCELLED';
          const { rows: [followup] } = await db.query('SELECT case_id, active FROM swagat_diagnostic_cancellation_followups WHERE order_id = $1', [order.externalId]);
          if (needsStaff && !followup) {
            const caseId = randomUUID();
            await db.query(`INSERT INTO swagat_escalations (case_id, summary, priority, call_id, status, assignee_id)
              VALUES ($1,$2,'ROUTINE',$3,'OPEN',NULL)`, [caseId, `Patient ${actor.id} cancelled the scan but kept the review for ${order.externalId}. Review requires staff follow-up.`, 'diagnostic-cancellation:' + order.externalId]);
            await db.query('INSERT INTO swagat_diagnostic_cancellation_followups (order_id, case_id) VALUES ($1,$2)', [order.externalId, caseId]);
          } else if (!needsStaff && followup?.active) {
            await db.query('UPDATE swagat_diagnostic_cancellation_followups SET active = false WHERE order_id = $1', [order.externalId]);
            await db.query(`UPDATE swagat_escalations SET summary = $2 WHERE case_id = $1 AND status <> 'RESOLVED'`, [followup.case_id, `The patient also cancelled the review for ${order.externalId}; no scheduling follow-up is required.`]);
          }
          return details(db, order);
        });
      });
    },
    async rescheduleDiagnosticReview({ request, actor, params, body }) {
      const scope = requestScope(request, actor, 'rescheduleDiagnosticReview', params.orderId);
      try {
        return await transaction(pool, async db => {
          const order = await orderFor(db, params.orderId, actor, true);
          return once(db, scope, { slotId: body.slotId, ...(body.approvalId ? { approvalId: body.approvalId } : {}) }, async () => {
            const booking = await linked(db, order.externalId);
            if (!booking) reject(409, 'ORDER_NOT_BOOKED', 'Book the diagnostic order first.');
            if (booking.review?.status === 'CANCELLED' || booking.scan.status === 'CANCELLED') reject(409, 'APPOINTMENT_CANCELLED', 'Contact hospital staff regarding a cancelled diagnostic appointment.');
            const report = await adapter.getReportStatus(order.externalId, db);
            if (['CANCELLED','REQUIRES_STAFF_REVIEW'].includes(report.status)) reject(409, 'REPORT_STATE_CONFLICT', 'Contact hospital staff before rescheduling.');
            if (!booking.review) reject(409, 'REVIEW_NOT_BOOKED', 'This order has no review.');
            const original = byId.get(booking.review.slotId);
            const review = original.serviceId ? slotOf(body.slotId, order.relatedReviewServiceExternalId) : byId.get(body.slotId);
            if (!review || (!original.serviceId && (review.serviceId || review.doctorId !== original.doctorId))) {
              reject(400, 'INVALID_SLOT', 'Choose a slot with the same doctor.');
            }
            if (slotEligibility(review, clock()) !== 'available') reject(409, 'SLOT_UNAVAILABLE', 'Choose a future review slot.');
            const readyAt = report.actualReadyAt ?? report.expectedReadyAt;
            const approval = await currentReviewApproval(db, order.externalId);
            if (body.approvalId && (approval?.status !== 'AWAITING_PATIENT' || body.approvalId !== approval.approvalId)) reject(409, 'APPROVAL_CHANGED', 'Refresh the diagnostic order and confirm the current request.');
            if (approval?.status === 'AWAITING_PATIENT' && body.approvalId !== approval.approvalId) reject(409, 'APPROVAL_REQUIRED', 'Confirm the current review approval request.');
            if (!readyAt || Date.parse(review.startsAt) < Date.parse(readyAt) + (order.reviewBufferMinutes ?? (original.serviceId ? 0 : 10)) * 60000) reject(409, 'REPORT_TIMING_CONFLICT', 'Choose a review after the expected report-ready time.');
            if (booking.review.slotId !== review.slotId) {
              const {rows:[target]}=await db.query('SELECT allocation_status FROM swagat_slots WHERE slot_id=$1 FOR UPDATE',[review.slotId]);
              if(target?.allocation_status!=='available')reject(409,'SLOT_UNAVAILABLE','This review slot is allocated or blocked.');
              const overlaps = await occupiedTimes(db, actor, booking.review.appointmentId);
              if (overlaps(review)) reject(409, 'PATIENT_OVERLAP', 'The patient has another appointment at this time.');
              await db.query('UPDATE swagat_appointments SET slot_id = $1 WHERE appointment_id = $2', [review.slotId, booking.review.appointmentId]);
              await emitAppointmentEvent(db, booking.review, 'appointment.rescheduled');
              if (approval?.status === 'AWAITING_PATIENT') await db.query("UPDATE swagat_review_approvals SET status = 'APPROVED', approved_slot_id = $2, approved_at = now() WHERE approval_id = $1", [approval.approvalId, review.slotId]);
            }
            return details(db, order);
          });
        });
      } catch (error) {
        if (error.code === '23505' && error.constraint === 'swagat_appointments_slot_id_key') reject(409, 'SLOT_UNAVAILABLE', 'Choose another slot.');
        if (error.code === '40P01') reject(409, 'BOOKING_CONFLICT', 'Retry the booking.');
        throw error;
      }
    },
  };
}
