# SWAGAT 1.0 — Product Requirements

## Goal

Provide safe, phone-first patient access. Patients call a voice agent for administrative requests; a PWA provides self-service; WhatsApp sends permitted follow-ups, reminders, and status messages.

## Users and journeys

- New patients provide name, date of birth, gender, and mobile number; the system creates a numeric patient ID.
- In the synthetic demo, existing patients sign in using their numeric patient ID before protected actions. Production requires verified identity.
- Receptionists handle registration and basic appointment requests; triage nurses handle assigned triage work; supervisors review chats/escalations and assign cases; admins manage configuration and access.
- The agent rate-limits calls, verifies identity, captures the request, asks relevant follow-ups, uses approved tools for scheduling/rescheduling/cancellation/report-delay, and escalates sensitive, unclear, or urgent cases.

## Safety requirements

No diagnosis, medical advice, invented facts, or vague assurances. The model cannot directly edit records and may use only allow-listed backend tools. Availability, identity, permission, and status come from systems of record. Record consent, restrict fields by role, encrypt sensitive data, audit access/exports, and apply retention/deletion rules.

## Success criteria

Verified patients complete supported requests end to end; retries do not duplicate bookings or notifications; risky requests are refused or escalated; staff see only role-permitted data; sensitive access and workflow transitions are traceable.

## Out of scope

Autonomous clinical decisions, diagnosis, prescriptions, unrestricted record editing, and replacing emergency services.
