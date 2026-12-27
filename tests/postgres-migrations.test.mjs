import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { postgresEnvironment } from './support/postgres-environment.mjs';

const enabled = Boolean(process.env.TEST_DATABASE_URL);
const migrationFiles = ['001-scheduling.sql', '002-access.sql', '003-diagnostics.sql'];

async function verify(request, patientId) {
  const challenge = await request('/verification/challenges', { method: 'POST', body: { patientId } });
  assert.equal(challenge.status, 201);
  const session = await request('/verification/confirm', { method: 'POST', body: { challengeId: challenge.data.challengeId, code: '123456' } });
  assert.equal(session.status, 200);
  return session.data.accessToken;
}
async function assertCurrentSchema(db) {
  const { rows: [index] } = await db.query("SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'swagat_appointments_slot_id_key'");
  assert.match(index.indexdef, /CREATE UNIQUE INDEX/);
  assert.match(index.indexdef, /WHERE.*CONFIRMED.*PENDING/);
  const { rows: [approvalIndex] } = await db.query("SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'swagat_one_pending_review_approval'");
  assert.match(approvalIndex.indexdef, /CREATE UNIQUE INDEX/);
  assert.match(approvalIndex.indexdef, /AWAITING_PATIENT/);
  const { rows } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = current_schema()");
  const {rows: [legacy]} = await db.query("SELECT to_regclass('swagat_patient_pins') AS name");
  assert.equal(legacy.name, null);
  for (const table of ['swagat_pin_enrollment_grants','swagat_voice_pins','swagat_voice_calls','swagat_patients','swagat_sessions','swagat_appointments','swagat_diagnostic_orders','swagat_review_approvals','swagat_report_delay_notifications','swagat_appointment_cancellations','swagat_appointment_notification_claims']) {
    assert.ok(rows.some(row => row.tablename === table), 'Missing table ' + table);
  }
}

test('migrations through 015 initialize a completely empty PostgreSQL database and safely rerun', { skip: !enabled }, async t => {
  const { db, start, name } = await postgresEnvironment(t, { database: true });
  const { rows: [before] } = await db.query("SELECT current_database() AS name, count(*)::int AS tables FROM pg_tables WHERE schemaname = current_schema()");
  assert.equal(before.name, name);
  assert.equal(before.tables, 0);
  const { request } = await start();
  assert.deepEqual((await request('/health')).data, { mode: 'postgres', ok: true });
  await assertCurrentSchema(db);
  const patient = await verify(request, '100001');
  const booked = await request('/appointments', { method: 'POST', body: { slotId: 'slot-1', confirmedByPatient: true }, token: patient, key: 'fresh-booking' });
  assert.equal(booked.status, 201);
  const restarted = await start();
  assert.deepEqual((await restarted.request('/appointments/' + booked.data.appointmentId, { token: patient })).data, booked.data);
  assert.deepEqual((await restarted.request('/slots?doctorId=DR001')).data.filter(slot => slot.startsAt.startsWith('2030-01-15')).map(slot => slot.slotId), ['slot-2']);
  assert.equal((await restarted.request('/notifications/events', { token: 'mock-service' })).data.length, 1);
  await assertCurrentSchema(db);
  t.diagnostic('Fresh database: empty before startup; migrations through 015 applied; appointment and notification retained on rerun.');
});

test('upgrading populated pre-delay/pre-cancellation PostgreSQL database preserves appointments and backfills once', { skip: !enabled }, async t => {
  const { db, start } = await postgresEnvironment(t, { database: true });
  for (const file of migrationFiles) await db.query(await readFile(new URL('../apps/api/persistence/' + file, import.meta.url), 'utf8'));
  await db.query("INSERT INTO swagat_patients (patient_id,name,mobile,date_of_birth,gender,whatsapp_opt_in) VALUES ('100001','Legacy patient','+12025550101','1990-01-01','undisclosed',true),('100002','Legacy second','+12025550102','1994-05-01','undisclosed',false)");
  const { rows: [registered] } = await db.query("INSERT INTO swagat_patients (name,mobile,date_of_birth,gender) VALUES ('Legacy registration','+12025550198','1995-01-02','undisclosed') RETURNING patient_id");
  assert.equal(registered.patient_id, '100003');
  for (const slot of ['slot-1','slot-2','scan-1','review-1']) await db.query('INSERT INTO swagat_slots VALUES ($1)', [slot]);
  const appointment = { appointmentId: 'legacy-appointment', patientId: '100001', slotId: 'slot-1', status: 'CONFIRMED' };
  const pending = { appointmentId: 'legacy-pending', patientId: '100002', slotId: 'slot-2', status: 'PENDING' };
  const scan = { appointmentId: 'legacy-scan', patientId: '100001', slotId: 'scan-1', status: 'CONFIRMED' };
  const review = { appointmentId: 'legacy-review', patientId: '100001', slotId: 'review-1', status: 'CONFIRMED' };
  for (const item of [appointment, pending, scan, review]) await db.query('INSERT INTO swagat_appointments VALUES ($1,$2,$3,$4)', [item.appointmentId,item.patientId,item.slotId,item.status]);
  const order = { externalId: 'order-scan-1', patientExternalId: '100001', serviceExternalId: 'scan', relatedReviewServiceExternalId: 'review', orderingDoctorExternalId: 'DR001', status: 'active', issuedAt: '2030-01-01T00:00:00Z' };
  const report = { orderExternalId: order.externalId, status: 'DELAYED', expectedReadyAt: '2030-01-15T08:30:00.000Z', actualReadyAt: null, updatedAt: '2030-01-15T07:00:00Z', isEstimate: true };
  await db.query('INSERT INTO swagat_diagnostic_orders VALUES ($1,$2,$3)', [order.externalId, order.patientExternalId, order]);
  await db.query('INSERT INTO swagat_reports VALUES ($1,$2)', [order.externalId, report]);
  await db.query('INSERT INTO swagat_linked_bookings VALUES ($1,$2,$3)', [order.externalId, scan.appointmentId, review.appointmentId]);
  const event = { eventId: 'legacy-event', type: 'appointment.confirmed', appointmentId: appointment.appointmentId, patientId: appointment.patientId, occurredAt: '2030-01-01T00:00:00Z' };
  await db.query('INSERT INTO swagat_events (event_id,payload) VALUES ($1,$2)', [event.eventId,event]);
  await db.query("INSERT INTO swagat_receipts VALUES ($1,'DELIVERED')", [event.eventId]);
  const key = 'legacy-book-key';
  const scope = JSON.stringify([appointment.patientId, 'bookAppointment', null, key]);
  await db.query('INSERT INTO swagat_booking_requests VALUES ($1,$2,$3)', [scope, appointment.slotId, appointment]);
  const before = await db.query('SELECT * FROM swagat_appointments ORDER BY appointment_id');
  const { request } = await start();
  await assertCurrentSchema(db);
  const after = await db.query('SELECT * FROM swagat_appointments ORDER BY appointment_id');
  assert.deepEqual(after.rows.filter(row => row.appointment_id !== 'APT-EX-001'), before.rows);
  const token = await verify(request, '100001');
  const other = await verify(request, '100002');
  assert.deepEqual((await request('/appointments/' + appointment.appointmentId, { token })).data, appointment);
  assert.deepEqual((await request('/appointments/' + pending.appointmentId, { token: other })).data, pending);
  assert.deepEqual((await request('/appointments', { method: 'POST', token, key, body: { slotId: 'slot-1', confirmedByPatient: true } })).data, appointment);
  const orderResult = (await request('/diagnostic-orders/order-scan-1', { token })).data;
  assert.deepEqual(orderResult.scan, scan);
  assert.deepEqual(orderResult.review, review);
  assert.equal(orderResult.report.status, 'DELAYED');
  assert.equal(orderResult.reviewApproval.status, 'AWAITING_PATIENT');
  const eventFeed = (await request('/notifications/events', { token: 'mock-service' })).data;
  assert.deepEqual(eventFeed[0], event);
  assert.equal(eventFeed.filter(item => item.type === 'report.delayed').length, 1);
  assert.equal((await request('/notifications/appointment-events/legacy-event/route', { token: 'mock-service' })).data.reason, 'ALREADY_HANDLED');
  const newRegistration = await request('/patients', { method: 'POST', body: { name: 'New after upgrade', mobile: '+12025550197', dateOfBirth: '1996-01-02', gender: 'undisclosed' } });
  assert.equal(newRegistration.data.patientId, '100011');
  const restarted = await start();
  const rerunOrder = (await restarted.request('/diagnostic-orders/order-scan-1', { token })).data;
  assert.equal(rerunOrder.reviewApproval.approvalId, orderResult.reviewApproval.approvalId);
  assert.equal((await restarted.request('/notifications/events', { token: 'mock-service' })).data.filter(item => item.type === 'report.delayed').length, 1);
  const cancelled = await restarted.request('/appointments/legacy-appointment/cancel', { method: 'POST', body: { confirmedByPatient: true }, token, key: 'legacy-cancel' });
  assert.equal(cancelled.data.status, 'CANCELLED');
  const rebooked = await restarted.request('/appointments', { method: 'POST', body: { confirmedByPatient: true, slotId: 'slot-1' }, token: other, key: 'rebook-released-slot' });
  assert.equal(rebooked.status, 201);
  assert.notEqual(rebooked.data.appointmentId, appointment.appointmentId);
  assert.equal((await restarted.request('/appointments/legacy-appointment', { token })).data.status, 'CANCELLED');
  assert.equal((await restarted.request('/appointments/legacy-pending/cancel', { method: 'POST', body: { confirmedByPatient: true }, token: other, key: 'legacy-pending-cancel' })).data.status, 'CANCELLED');
  assert.ok((await restarted.request('/slots?doctorId=DR001')).data.some(slot => slot.slotId === 'slot-2'));
  await assertCurrentSchema(db);
  t.diagnostic('Existing database: applied 001–003, seeded four legacy appointments, receipt, idempotency record and registration; upgraded 004–006; preserved all rows, backfilled one approval/event, reran startup and released/rebooked legacy reservations.');
});
