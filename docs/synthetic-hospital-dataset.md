# Synthetic hospital dataset

`fixtures/hospital.json` is the source of fictional hospital records. It contains no imported hospital records or live credentials. Names, references, encounter summaries and conditions were invented for testing.

## Contents

| Collection | Purpose |
|---|---|
| `datasetMetadata` | Schema version, source, time zone and reference date |
| `departments` | Four departments with codes, locations and active status |
| `doctors` | Twenty clinicians, five per department, with designations, service links and fictional registration references |
| `services` | Consultation, diagnostic and review services with department and duration |
| `staff` | Reception, supervisor, admin and two active triage nurses, including department coverage and nurse shifts |
| `patients` | Ten numeric patient IDs with demographics, fictional mobile numbers, department, history reference and WhatsApp preference |
| `patientHistories` | Linked encounters, recorded conditions, allergy status, communication preferences and pediatric guardian details |
| `encounters` | Prior visits with clinician, service, date, reason and administrative summary |
| `slots` | 802 deterministic 30-minute consultation slots across 11 dates, including blocked and unavailable slots |
| `doctorWorkingHours` | Weekly local working windows, time zone and effective date range for each doctor |
| `doctorLeave` | Approved full-day and partial-day absences with start and end times |
| `doctorSessions` | Dated morning and afternoon sessions, linked to doctors, services and existing slots |
| `resources`, `diagnosticSlots` | Capacity-one imaging and review resources and their slots |
| `diagnosticOrders`, `reports` | Linked diagnostic orders and initial administrative report statuses |
| `scenarios` | Reference-time examples of booked, blocked, unavailable, expired and available slots, plus supervisor-led triage cases |

All timestamps include an offset. The fixed scenario date uses Asia/Kolkata. Mobile numbers use the reserved North American fictional range to avoid contacting real subscribers. Pediatric mobile numbers represent the recorded guardian's contact. An allergy status of `NOT_RECORDED` means the information is unknown. `NONE_REPORTED` represents a recorded absence of reported allergies.

Weekly weekdays use ISO numbering, Monday 1 through Sunday 7. Eight weekly patterns cover January 14–25, 2030, with 401 dated sessions. Approved leave removes overlapping sessions. A session window represents working time. Its listed slots are eligible for booking subject to status, time and existing reservations.

Diagnostic sessions reserve their assigned clinicians. Overlapping consultation slots are marked unavailable to prevent scheduling the same clinician across both services.

## Runtime behavior

The local mock API recalculates doctor consultation availability when the date changes in Asia/Kolkata. On December 26, 2026, the booking window runs through January 8, 2027, inclusive. Each new day moves the window forward without restarting the server. Doctor schedules, leave, blocked slots, reservations and elapsed times still determine which slots are offered. The January 2030 fixture remains the schedule template and the source for fixed-date regression tests.

The API checks working hours, sessions, approved leave and slot status when listing or booking slots. PostgreSQL seeds patients, staff, slot IDs, diagnostic orders, initial reports and the example confirmed appointment. Booked slots are excluded through the reservation ledger. Blocked and unavailable slots cannot be booked. Triage cases remain illustrative snapshots. Patient histories and nurse coverage are persisted. Department-aware escalation assignment checks nurse coverage when a department is supplied. Service and location fields remain fixture metadata.

The public HospitalAdapter contract remains unchanged. The API projects directory records to the existing response schema. Existing database patient records are preserved during startup, so a fresh test database is needed to inspect all new patient seeds.

Run `npm test` to validate record counts, references, slot durations, coverage and assignment chronology. PostgreSQL integration tests additionally require `TEST_DATABASE_URL`.
