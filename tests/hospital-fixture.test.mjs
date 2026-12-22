import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/hospital.json', import.meta.url)));

test('synthetic hospital directory is complete and internally consistent', () => {
  assert.deepEqual(fixture.departments.map(d => d.name), ['General Medicine', 'Cardiology', 'Pediatrics', 'Diagnostics']);
  assert.equal(fixture.doctors.length, 20);
  assert.equal(new Set(fixture.doctors.map(d => d.doctorId)).size, 20);
  for (const department of fixture.departments) {
    assert.equal(fixture.doctors.filter(d => d.departmentId === department.departmentId).length, 5);
  }
  assert.equal(fixture.staff.filter(s => s.role === 'triage' && s.active).length, 2);
  const departments = new Set(fixture.departments.map(d => d.departmentId));
  for (const staff of fixture.staff) assert.ok(departments.has(staff.departmentId));
  assert.equal(fixture.patients.length, 10);
  for (const patient of fixture.patients) {
    assert.match(patient.patientId, /^\d+$/);
    assert.ok(departments.has(patient.departmentId));
    assert.ok(patient.historyReference);
    assert.match(patient.mobile, /^\+120255501\d{2}$/);
    assert.equal(typeof patient.whatsappOptIn, 'boolean');
  }
  assert.equal(new Set(fixture.patients.map(p => p.patientId)).size, 10);
  assert.equal(new Set(fixture.patients.map(p => p.mobile)).size, 10);
  const doctors = new Set(fixture.doctors.map(d => d.doctorId));
  const slotIds = new Set();
  for (const slot of fixture.slots) {
    assert.ok(doctors.has(slot.doctorId));
    assert.ok(!slotIds.has(slot.slotId));
    slotIds.add(slot.slotId);
    assert.equal(Date.parse(slot.endsAt) - Date.parse(slot.startsAt), 30 * 60 * 1000);
  }
  for (const doctor of doctors) assert.ok(fixture.slots.some(s => s.doctorId === doctor));
  assert.doesNotMatch(JSON.stringify(fixture), /Demo Patient|Dr\. Demo|doctor-demo|triage-demo/i);
});

test('hospital histories, services and operational examples reference valid records', () => {
  const index = (rows, key) => {
    const map = new Map(rows.map(row => [row[key], row]));
    assert.equal(map.size, rows.length, 'Duplicate ' + key);
    return map;
  };
  const departments = index(fixture.departments, 'departmentId');
  const doctors = index(fixture.doctors, 'doctorId');
  const patients = index(fixture.patients, 'patientId');
  const staff = index(fixture.staff, 'staffId');
  const services = index(fixture.services, 'serviceId');
  const encounters = index(fixture.encounters, 'encounterId');
  const histories = index(fixture.patientHistories, 'historyReference');
  const slots = index(fixture.slots, 'slotId');
  assert.equal(fixture.datasetMetadata.synthetic, true);
  for (const service of services.values()) assert.ok(departments.has(service.departmentId));
  for (const doctor of doctors.values()) {
    for (const id of doctor.serviceIds) assert.equal(services.get(id)?.departmentId, doctor.departmentId);
  }
  for (const encounter of encounters.values()) {
    assert.equal(patients.get(encounter.patientId)?.historyReference, encounter.historyReference);
    assert.equal(doctors.get(encounter.doctorId)?.departmentId, encounter.departmentId);
    assert.ok(doctors.get(encounter.doctorId).serviceIds.includes(encounter.serviceId));
    assert.ok(Date.parse(encounter.occurredAt) < Date.parse(fixture.scenarios[0].asOf));
  }
  for (const patient of patients.values()) {
    const history = histories.get(patient.historyReference);
    assert.equal(history?.patientId, patient.patientId);
    assert.equal(history.communicationPreference.whatsappOptIn, patient.whatsappOptIn);
    for (const id of history.encounterIds) assert.equal(encounters.get(id)?.patientId, patient.patientId);
  }
  for (const scenario of fixture.scenarios) {
    for (const state of scenario.slotStates) {
      const slot = slots.get(state.slotId);
      assert.ok(slot);
      if (state.status === 'EXPIRED') assert.ok(Date.parse(slot.startsAt) <= Date.parse(scenario.asOf));
      if (state.status === 'BOOKED') assert.ok(scenario.appointments.some(a => a.appointmentId === state.appointmentId && a.slotId === state.slotId));
    }
    for (const appointment of scenario.appointments) {
      assert.ok(patients.has(appointment.patientId));
      assert.ok(doctors.get(slots.get(appointment.slotId)?.doctorId)?.serviceIds.includes(appointment.serviceId));
    }
    for (const triage of scenario.triageCases) {
      assert.ok(patients.has(triage.patientId));
      if (triage.status === 'OPEN') {
        assert.equal(triage.assignedTo, null);
        assert.equal(triage.acceptedAt, null);
      } else {
        const nurse = staff.get(triage.assignedTo);
        assert.equal(nurse?.role, 'triage');
        assert.ok(nurse.active && nurse.coverageDepartmentIds.includes(triage.departmentId));
        assert.equal(staff.get(triage.assignedBy)?.role, 'supervisor');
        if (triage.status === 'ACCEPTED') assert.ok(Date.parse(triage.acceptedAt) >= Date.parse(triage.assignedAt));
        else assert.equal(triage.acceptedAt, null);
      }
    }
  }
  const resources = index(fixture.resources, 'resourceId');
  for (const slot of fixture.diagnosticSlots) {
    assert.equal(resources.get(slot.doctorId)?.serviceId, slot.serviceId);
    assert.equal(Date.parse(slot.endsAt) - Date.parse(slot.startsAt), 30 * 60 * 1000);
  }
  const orders = index(fixture.diagnosticOrders, 'externalId');
  for (const order of orders.values()) {
    assert.ok(patients.has(order.patientExternalId));
    assert.ok(doctors.has(order.orderingDoctorExternalId));
  }
  for (const report of fixture.reports) assert.ok(orders.has(report.orderExternalId));
});

test('doctor sessions respect working hours and approved leave', () => {
  const doctors = new Map(fixture.doctors.map(d => [d.doctorId, d]));
  const hours = new Map(fixture.doctorWorkingHours.map(h => [h.doctorId, h]));
  assert.equal(hours.size, doctors.size);
  assert.equal(new Set(fixture.doctorSessions.map(s => s.sessionId)).size, fixture.doctorSessions.length);
  for (const leave of fixture.doctorLeave) {
    assert.ok(doctors.has(leave.doctorId));
    assert.ok(Date.parse(leave.startsAt) < Date.parse(leave.endsAt));
  }
  for (const session of fixture.doctorSessions) {
    const doctor = doctors.get(session.doctorId);
    const schedule = hours.get(session.doctorId);
    assert.equal(doctor?.departmentId, session.departmentId);
    assert.equal(schedule.timeZone, 'Asia/Kolkata');
    const date = session.startsAt.slice(0, 10);
    assert.ok(date >= schedule.effectiveFrom && date <= schedule.effectiveThrough);
    const weekday = new Date(date + 'T12:00:00Z').getUTCDay() || 7;
    const windows = schedule.weeklyHours.find(h => h.weekday === weekday)?.windows ?? [];
    assert.ok(windows.some(w => w.start <= session.startsAt.slice(11, 16) && w.end >= session.endsAt.slice(11, 16)));
    assert.ok(session.serviceIds.every(id => doctor.serviceIds.includes(id)));
    assert.ok(!fixture.doctorLeave.some(l => l.doctorId === session.doctorId && l.status === 'APPROVED' &&
      Date.parse(l.startsAt) < Date.parse(session.endsAt) && Date.parse(l.endsAt) > Date.parse(session.startsAt)));
  }
  for (const slot of fixture.slots) {
    const sessions = fixture.doctorSessions.filter(s => s.slotIds.includes(slot.slotId));
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].doctorId, slot.doctorId);
    assert.ok(Date.parse(slot.startsAt) >= Date.parse(sessions[0].startsAt));
    assert.ok(Date.parse(slot.endsAt) <= Date.parse(sessions[0].endsAt));
  }
  const byDoctor = new Map();
  for (const slot of fixture.slots) {
    if (!byDoctor.has(slot.doctorId)) byDoctor.set(slot.doctorId, []);
    byDoctor.get(slot.doctorId).push(slot);
  }
  for (const slots of byDoctor.values()) {
    slots.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    for (let i = 1; i < slots.length; i++) {
      assert.ok(Date.parse(slots[i - 1].endsAt) <= Date.parse(slots[i].startsAt), 'Overlapping clinician slots');
    }
  }
  assert.ok(new Set(fixture.slots.map(s => s.startsAt.slice(0, 10))).size > 1);
  assert.ok(new Set(fixture.doctorWorkingHours.map(h => JSON.stringify(h.weeklyHours))).size > 2);
  for (const slot of fixture.diagnosticSlots) {
    const resource = fixture.resources.find(r => r.resourceId === slot.doctorId);
    const session = fixture.doctorSessions.find(s => s.doctorId === resource?.doctorId &&
      Date.parse(s.startsAt) <= Date.parse(slot.startsAt) && Date.parse(s.endsAt) >= Date.parse(slot.endsAt));
    assert.ok(session?.serviceIds.includes(slot.serviceId), 'Diagnostic resource outside clinician session');
    for (const consultation of byDoctor.get(resource.doctorId) ?? []) {
      if (Date.parse(consultation.startsAt) < Date.parse(slot.endsAt) && Date.parse(consultation.endsAt) > Date.parse(slot.startsAt)) {
        assert.equal(consultation.status, 'UNAVAILABLE', 'Clinician double-booking across services');
      }
    }
  }
});
