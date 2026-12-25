# Swagat synthetic hospital dataset map

Schema **1.3** · **20 doctors** · **4 departments** · **10 patients** · **5 staff** · Asia/Kolkata

[Source fixture](../fixtures/hospital.json)

## Dataset counts

| Item | Count |
| --- | ---: |
| Appointment departments | 4 |
| Appointment doctors | 20 (5 per department) |
| Emergency departments | 1 |
| Emergency doctors | 12 |
| Emergency coverage shifts | 3 per day |
| Triage nurses | 2 |
| Other staff | 3 |
| Patients | 10 |
| Services | 7 |
| Consultation slot records | 802 |
| Doctor sessions | 401 |
| Doctor working-hours records | 20 |
| Doctor leave records | 4 |
| Patient histories | 10 |
| Past visits | 10 |
| Diagnostic resources | 2 |
| Diagnostic slots | 5 |
| Diagnostic orders | 2 |
| Diagnostic reports | 2 |
| Test scenario snapshots | 1 |
| Example bookings | 1 |
| Example triage cases | 3 |

## Departments and test patients

The Emergency Department is stored separately in the fixture and accepts walk-in and ambulance arrivals around the clock. Each duty shift has a lead and a second clinician, with a 15-minute handover between teams. Shift times are 06:00–14:00, 14:00–22:00 and 22:00–06:00 the next day (IST). The dataset models intake, triage, assessment and disposition. Emergency has zero bookable appointment slots.

| Department | Code | Location | Doctors | Patient IDs | Consultation slot records |
| --- | --- | --- | ---: | --- | ---: |
| General Medicine | GM | Outpatient Block A, Floor 1 | 5 | 100001, 100003, 100008 | 198 |
| Cardiology | CAR | Heart Centre, Floor 2 | 5 | 100002, 100004, 100010 | 200 |
| Pediatrics | PED | Children’s Wing, Floor 1 | 5 | 100005, 100006 | 202 |
| Diagnostics | DIA | Diagnostic Centre, Ground Floor | 5 | 100007, 100009 | 202 |

Patient IDs are grouped by the department recorded in the fixture. The 802 consultation slot records include blocked and unavailable slots. Check the running API for open times.

## Doctor roster

| Department | Doctor ID | Doctor |
| --- | --- | --- |
| General Medicine | DR001 | Dr. Ananya Vardhan |
| General Medicine | DR002 | Dr. Rohan Mehta |
| General Medicine | DR003 | Dr. Meera Kulkarni |
| General Medicine | DR004 | Dr. Kabir Sethi |
| General Medicine | DR005 | Dr. Nisha Bendre |
| Cardiology | DR006 | Dr. Arvind Narayan |
| Cardiology | DR007 | Dr. Ishita Deshmukh |
| Cardiology | DR008 | Dr. Vivek Raman |
| Cardiology | DR009 | Dr. Farah Qureshi |
| Cardiology | DR010 | Dr. Devika Rao |
| Pediatrics | DR011 | Dr. Aditi Menon |
| Pediatrics | DR012 | Dr. Neel Chatterjee |
| Pediatrics | DR013 | Dr. Sara Khanna |
| Pediatrics | DR014 | Dr. Aditya Pillai |
| Pediatrics | DR015 | Dr. Ritika Bose |
| Diagnostics | DR016 | Dr. Pranav Iyer |
| Diagnostics | DR017 | Dr. Zoya Mirza |
| Diagnostics | DR018 | Dr. Sanjay Venkatesh |
| Diagnostics | DR019 | Dr. Leena Bhat |
| Diagnostics | DR020 | Dr. Rahul Kapoor |

## Entity relationships

This diagram shows logical relationships in the fixture. Some links are stored as arrays of IDs. Open this page on GitHub to render the diagram.

```mermaid
erDiagram
    DEPARTMENT ||--o{ DOCTOR : contains
    DEPARTMENT ||--o{ SERVICE : offers
    DEPARTMENT ||--o{ PATIENT : recorded_for
    DOCTOR }o--o{ SERVICE : provides
    DOCTOR ||--|| WORKING_HOURS : follows
    DOCTOR ||--o{ LEAVE : takes
    DOCTOR ||--o{ SESSION : runs
    DOCTOR ||--o{ CONSULTATION_SLOT : has
    SESSION ||--o{ CONSULTATION_SLOT : lists
    PATIENT ||--|| PATIENT_HISTORY : has
    PATIENT_HISTORY ||--o{ ENCOUNTER : records
    DOCTOR ||--o{ ENCOUNTER : attends
    PATIENT ||--o{ DIAGNOSTIC_ORDER : receives
    DOCTOR ||--o{ DIAGNOSTIC_ORDER : orders
    SERVICE ||--o{ DIAGNOSTIC_ORDER : requested_for
    DIAGNOSTIC_ORDER ||--o| REPORT : tracks
    SERVICE ||--o{ RESOURCE : uses
    SERVICE ||--o{ DIAGNOSTIC_SLOT : offers
    DOCTOR ||--o{ DIAGNOSTIC_SLOT : has
    PATIENT ||--o{ EXAMPLE_APPOINTMENT : books
    CONSULTATION_SLOT ||--o| EXAMPLE_APPOINTMENT : reserved_by
```

## Supporting records

| Collection | Count | Test reference |
| --- | ---: | --- |
| Staff | 5 | Reception ST001, supervisor ST002, triage nurses NUR001 and NUR002, admin ST003 |
| Services | 7 | General medicine consultation (CONS-GM); Cardiology consultation (CONS-CAR); Pediatric consultation (CONS-PED); Radiology image review (RAD-REVIEW); Pathology report review (PATH-REVIEW); Imaging appointment (scan); Post-imaging consultation (review) |
| Doctor working hours | 20 | One record per doctor |
| Doctor leave | 4 | Full-day and partial-day absences |
| Doctor sessions | 401 | Dated sessions with consultation slot IDs |
| Patient histories and encounters | 10 each | Synthetic history and prior visit records |
| Diagnostic resources and slots | 2 resources, 5 slots | Imaging and review scheduling |
| Diagnostic orders and reports | 2 each | order-scan-1 for patient 100001, order-scan-2 for patient 100002. Both reports start as ORDERED. |
| Scenario snapshots | 1 | HIS-OPS-001 contains 6 slot-state examples, 1 appointment and 3 illustrative triage cases. |

## Browser testing shortcuts

| Try | Expected result |
| --- | --- |
| “How many doctors do you have in Cardiology?” | Five. “Who are they?” should use the same department. |
| “What times does Dr. Arvind Narayan have tomorrow?” | Availability for DR006 on the requested date. |
| Book with patient ID 100001 and confirm an offered slot | The backend writes the appointment after confirmation. |
| Ask for Orthopedics | The browser agent explains that the specialty is unavailable in the demo. |
| “I would like to speak to a nurse.” | The browser creates a local escalation case. |

The fixed fixture uses January 2030 dates. The rolling mock API offers a 14-calendar-day window including today. Use /v1/directory/departments and /v1/directory/doctors to verify the roster, and /v1/slots to check current openings.

See the [dataset notes](synthetic-hospital-dataset.md) and the [browser voice test setup](BROWSER-VOICE-AGENT-REPORT.md).
