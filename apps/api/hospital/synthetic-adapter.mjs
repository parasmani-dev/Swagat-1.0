import { randomUUID } from 'node:crypto';
import { slotEligibility } from './slot-eligibility.mjs';
import { hospitalFixture } from './synthetic-fixtures.mjs';

export async function emitAppointmentEvent(db, appointment, type) {
  const eventId = randomUUID();
  const event = { eventId, type, appointmentId: appointment.appointmentId,
    patientId: appointment.patientId, occurredAt: new Date().toISOString() };
  await db.query('INSERT INTO swagat_events (event_id, payload) VALUES ($1, $2)', [eventId, event]);
}

export async function transaction(pool, callback) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await callback(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally { db.release(); }
}
export async function patientAllocationConflict(db,patientId,items,slots){
  const byId=new Map(slots.map(s=>[s.slotId,s]));
  const {rows}=await db.query("SELECT slot_id FROM swagat_slots WHERE allocated_patient_id=$1 AND allocation_status='booked'",[patientId]);
  return rows.some(row=>{const allocated=byId.get(row.slot_id);return allocated&&items.some(item=>Date.parse(item.startsAt)<Date.parse(allocated.endsAt)&&Date.parse(item.endsAt)>Date.parse(allocated.startsAt));});
}

// The synthetic hospital shares the PostgreSQL reservation ledger with the API.
// A caller can supply its transaction when booking a linked diagnostic workflow.
export function createSyntheticHospitalAdapter(pool, slots, clock = () => Date.now()) {
  slots=[...new Map(slots.map(slot=>[slot.slotId,slot])).values()];
  const byId = new Map(slots.map(slot => [slot.slotId, slot]));
  const adapter = {
    adapterName: 'synthetic-postgres',
    supportsLinkedBooking: true,
    listDepartments() { return structuredClone(hospitalFixture.departments); },
    listDoctors(departmentId) { return structuredClone(hospitalFixture.doctors.filter(d => !departmentId || d.departmentId === departmentId)); },
    listNurses(departmentId) {
      return hospitalFixture.staff.filter(s => s.role === 'triage' && s.active && (!departmentId || s.coverageDepartmentIds.includes(departmentId)))
        .map(({ token, ...nurse }) => structuredClone(nurse));
    },
    async getPatientHistory(externalId, db = pool) {
      const { rows: [history] } = await db.query('SELECT department_id, payload FROM swagat_patient_histories WHERE patient_id = $1', [externalId]);
      return history ? { departmentId: history.department_id, ...history.payload } : null;
    },
    async getPatient(externalId, db = pool) {
      const { rows: [patient] } = await db.query('SELECT *, date_of_birth::text AS birth_date FROM swagat_patients WHERE patient_id = $1', [externalId]);
      if (!patient) return null;
      const history = await adapter.getPatientHistory(externalId, db);
      return { externalId, displayName: patient.name, dob: patient.birth_date,
        preferredLanguage: history?.communicationPreference?.language ?? 'en', identifiers: [{ type: 'mrn', value: externalId, verified: true },
          { type: 'phone', value: patient.mobile, verified: false }], synthetic: true };
    },
    async getOrder(externalId, db = pool) {
      const { rows: [order] } = await db.query('SELECT payload FROM swagat_diagnostic_orders WHERE order_id = $1', [externalId]);
      return order?.payload ?? null;
    },
    async listAvailability(resourceExternalId, date, db = pool) {
      const {rows:reserved}=await db.query("SELECT slot_id FROM swagat_slots WHERE allocation_status<>'available'");
      const { rows } = await db.query("SELECT slot_id FROM swagat_appointments WHERE status <> 'CANCELLED'");
      const occupied = new Set([...rows,...reserved].map(row => row.slot_id));
      return slots.filter(slot => slot.doctorId === resourceExternalId && slot.startsAt.slice(0, 10) === date).map(slot => ({
        externalId: slot.slotId, resourceExternalId, startsAt: slot.startsAt, endsAt: slot.endsAt,
        capacity: 1, status: occupied.has(slot.slotId) ? 'booked' : slotEligibility(slot, clock()),
      })).filter(slot => slot.status === 'available');
    },
    async getReportStatus(orderExternalId, db = pool) {
      const { rows: [report] } = await db.query('SELECT payload FROM swagat_reports WHERE order_id = $1', [orderExternalId]);
      return report?.payload ?? null;
    },
    async createBooking(request, db) {
      if (!db) return transaction(pool, client => adapter.createBooking(request, client));
      const rejected = (failureCode, failureMessage) => ({ idempotencyKey: request.idempotencyKey, state: 'rejected', savedBookings: [], failureCode, failureMessage });
      if (!request.idempotencyKey || !request.items?.length) return rejected('INVALID_BOOKING', 'Provide booking items and an idempotency key.');
      await db.query('INSERT INTO swagat_hospital_requests (request_key, request_payload) VALUES ($1,$2) ON CONFLICT DO NOTHING', [request.idempotencyKey, request]);
      const { rows: [previous] } = await db.query('SELECT request_payload = $2::jsonb AS matches, outcome FROM swagat_hospital_requests WHERE request_key = $1 FOR UPDATE', [request.idempotencyKey, request]);
      if (!previous.matches) return rejected('REQUEST_KEY_REUSED', 'Use a fresh booking key.');
      if (previous.outcome) return previous.outcome;
      const finish = async outcome => {
        await db.query('UPDATE swagat_hospital_requests SET outcome = $2 WHERE request_key = $1', [request.idempotencyKey, outcome]);
        return outcome;
      };
      if (!await adapter.getPatient(request.patientExternalId, db)) return finish(rejected('PATIENT_UNAVAILABLE', 'Patient unavailable.'));
      const ids = request.items.map(item => item.slotExternalId);
      const {rows:locked}=await db.query('SELECT slot_id,allocation_status FROM swagat_slots WHERE slot_id=ANY($1::text[]) ORDER BY slot_id FOR UPDATE',[ids]);
      if(locked.length!==ids.length||locked.some(row=>row.allocation_status!=='available'))return finish(rejected('SLOT_UNAVAILABLE','This slot is allocated or blocked. Choose another.'));
      if(await patientAllocationConflict(db,request.patientExternalId,request.items,slots))return finish(rejected('PATIENT_OVERLAP','The patient has an overlapping external allocation.'));
      if (new Set(ids).size !== ids.length || request.items.some(item => {
        const slot = byId.get(item.slotExternalId);
        return slot?.departmentId === 'emergency-doctors' || slotEligibility(slot, clock()) !== 'available' || !item.resourceExternalIds?.includes(slot.doctorId) || item.serviceExternalId !== (slot.serviceId ?? 'consultation') ||
          Date.parse(item.startsAt) !== Date.parse(slot.startsAt) || Date.parse(item.endsAt) !== Date.parse(slot.endsAt);
      })) return finish(rejected('INVALID_SLOT', 'Choose valid hospital slots.'));
      const savedBookings = [];
      await db.query('SAVEPOINT hospital_reservation');
      try {
        for (const item of [...request.items].sort((a,b) => a.slotExternalId.localeCompare(b.slotExternalId))) {
          const appointment = { appointmentId: randomUUID(), patientId: request.patientExternalId, slotId: item.slotExternalId, status: 'CONFIRMED' };
          await db.query('INSERT INTO swagat_appointments VALUES ($1,$2,$3,$4)', [appointment.appointmentId, appointment.patientId, appointment.slotId, appointment.status]);
          await emitAppointmentEvent(db, appointment, 'appointment.confirmed');
          savedBookings.push({ bookingRef: appointment.appointmentId, serviceExternalId: item.serviceExternalId,
            slotExternalId: item.slotExternalId, startsAt: item.startsAt, endsAt: item.endsAt });
        }
      } catch (error) {
        await db.query('ROLLBACK TO SAVEPOINT hospital_reservation');
        if (error.code === '23505' && error.constraint === 'swagat_appointments_slot_id_key') return finish(rejected('SLOT_UNAVAILABLE', 'Choose another slot.'));
        throw error;
      }
      await db.query('RELEASE SAVEPOINT hospital_reservation');
      return finish({ idempotencyKey: request.idempotencyKey, state: 'confirmed', savedBookings });
    },
    async reconcileBooking(idempotencyKey) {
      const { rows: [result] } = await pool.query('SELECT outcome FROM swagat_hospital_requests WHERE request_key = $1', [idempotencyKey]);
      return result?.outcome ?? null;
    },
    async cancelBooking(bookingRef, reason, db, { allowLinked = false } = {}) {
      if (!db) return transaction(pool, client => adapter.cancelBooking(bookingRef, reason, client, { allowLinked }));
      if (!reason?.trim()) return { cancelled: false };
      const { rows: [appointment] } = await db.query(`SELECT appointment_id AS "appointmentId", patient_id AS "patientId", slot_id AS "slotId", status
        FROM swagat_appointments WHERE appointment_id = $1 FOR UPDATE`, [bookingRef]);
      if (!appointment) return { cancelled: false };
      if (!allowLinked) {
        const { rowCount } = await db.query('SELECT 1 FROM swagat_linked_bookings WHERE scan_appointment_id = $1 OR review_appointment_id = $1', [bookingRef]);
        if (rowCount) return { cancelled: false };
      }
      if (appointment.status === 'CANCELLED') return { cancelled: true };
      const slot = byId.get(appointment.slotId);
      if (!slot || Date.parse(slot.startsAt) <= clock()) return { cancelled: false };
      await db.query("UPDATE swagat_appointments SET status = 'CANCELLED' WHERE appointment_id = $1", [bookingRef]);
      await db.query('INSERT INTO swagat_appointment_cancellations (appointment_id, reason) VALUES ($1,$2)', [bookingRef, reason]);
      await emitAppointmentEvent(db, appointment, 'appointment.cancelled');
      return { cancelled: true };
    },
  };
  return adapter;
}
