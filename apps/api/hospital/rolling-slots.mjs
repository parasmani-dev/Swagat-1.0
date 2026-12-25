import { slotEligibility } from './slot-eligibility.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_MS = 330 * 60 * 1000;

export function localDate(ms) {
  return new Date(ms + IST_MS).toISOString().slice(0, 10);
}

function shiftTimestamp(value, days) {
  const day = Date.parse(value.slice(0, 10) + 'T00:00:00Z');
  return new Date(day + days * DAY_MS).toISOString().slice(0, 10) + value.slice(10);
}

// Keep weekly fixture schedules aligned with their original weekdays. Generate
// dated IDs so an appointment cannot silently move when the demo is restarted.
export function createRollingConsultationSlots(slots, now) {
  const today = localDate(now);
  const todayMs = Date.parse(today + 'T00:00:00Z');
  const baseDay = Date.parse('2030-01-14T00:00:00Z');
  const cycleShift = Math.floor((todayMs - baseDay) / (14 * DAY_MS)) * 14;
  const end = new Date(todayMs + 14 * DAY_MS).toISOString().slice(0, 10);
  const results = [];
  // Repeat the two-week template on a fixed calendar so dates shared by
  // consecutive rolling windows retain the same slot IDs and schedules.
  for (const source of slots) {
    const sourceDay = source.startsAt.slice(0, 10);
    const sourceOffset = (Date.parse(sourceDay + 'T00:00:00Z') - baseDay) / DAY_MS;
    if (sourceOffset < 0 || sourceOffset >= 14) continue;
    for (const shift of [cycleShift, cycleShift + 14]) {
      const startsAt = shiftTimestamp(source.startsAt, shift);
      const day = startsAt.slice(0, 10);
      if (day < today || day >= end) continue;
      const endsAt = shiftTimestamp(source.endsAt, shift);
      const slotId = `${source.slotId}@${day}`;
      results.push({ ...source, slotId, startsAt, endsAt, sourceSlot: source, shiftDays: shift });
    }
  }
  return results.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export function rollingSlotEligibility(slot, now) {
  if (!slot?.sourceSlot) return slotEligibility(slot, now);
  // Evaluate the original fixture session, leave, and working schedule at its
  // equivalent date; expiry uses the actual runtime time.
  return slotEligibility(slot.sourceSlot, now - slot.shiftDays * DAY_MS);
}
