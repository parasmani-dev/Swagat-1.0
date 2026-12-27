import { activeFixture as fixture } from './active-fixture.mjs';
const hours = new Map(fixture.doctorWorkingHours.map(h => [h.doctorId, h]));
const sessions = new Map(fixture.doctorSessions.flatMap(s => s.slotIds.map(id => [id, s])));
const resources = new Map(fixture.resources.map(r => [r.resourceId, r]));
const diagnosticSessions = new Map(fixture.diagnosticSlots.map(slot => {
  const doctorId = resources.get(slot.doctorId)?.doctorId;
  const session = fixture.doctorSessions.find(s => s.doctorId === doctorId &&
    Date.parse(s.startsAt) <= Date.parse(slot.startsAt) && Date.parse(s.endsAt) >= Date.parse(slot.endsAt) &&
    s.serviceIds.includes(slot.serviceId));
  return [slot.slotId, { doctorId, session }];
}));
const leave = new Map();
for (const record of fixture.doctorLeave.filter(l => l.status === 'APPROVED')) {
  if (!leave.has(record.doctorId)) leave.set(record.doctorId, []);
  leave.get(record.doctorId).push(record);
}

// The fixture uses Asia/Kolkata throughout. Session membership is checked alongside
// weekly hours and leave so stale or manually edited slots cannot bypass the schedule.
function withinSchedule(slot) {
  const diagnostic = diagnosticSessions.get(slot.slotId);
  const doctorId = diagnostic?.doctorId ?? slot.doctorId;
  const session = diagnostic ? diagnostic.session : sessions.get(slot.slotId);
  const schedule = hours.get(doctorId);
  if (!session || !schedule || session.status !== 'SCHEDULED' || session.doctorId !== doctorId) return false;
  const start = Date.parse(slot.startsAt), end = Date.parse(slot.endsAt);
  if (end - start !== 30 * 60 * 1000 || start < Date.parse(session.startsAt) || end > Date.parse(session.endsAt)) return false;
  const local = new Date(start + 330 * 60 * 1000).toISOString();
  const date = local.slice(0, 10);
  if (date < schedule.effectiveFrom || date > schedule.effectiveThrough) return false;
  const weekday = new Date(date + 'T12:00:00Z').getUTCDay() || 7;
  const windows = schedule.weeklyHours.find(h => h.weekday === weekday)?.windows ?? [];
  const localEnd = new Date(end + 330 * 60 * 1000).toISOString();
  const nextMidnight=localEnd.slice(0,10)!==date&&localEnd.slice(11,16)==='00:00';
  if ((!nextMidnight&&localEnd.slice(0, 10) !== date) || !windows.some(w => w.start <= local.slice(11, 16) && w.end >= (nextMidnight?'24:00':localEnd.slice(11, 16)))) return false;
  return !(leave.get(doctorId) ?? []).some(l => Date.parse(l.startsAt) < end && Date.parse(l.endsAt) > start);
}

export function slotEligibility(slot, now) {
  if (!slot || !Number.isFinite(Date.parse(slot.startsAt)) || !Number.isFinite(Date.parse(slot.endsAt))) return 'blocked';
  if (slot.status && slot.status !== 'AVAILABLE') return 'blocked';
  if (!withinSchedule(slot)) return 'blocked';
  return Date.parse(slot.startsAt) <= now ? 'expired' : 'available';
}

export function publicSlot({ slotId, doctorId, startsAt, endsAt }) {
  return { slotId, doctorId, startsAt, endsAt };
}
