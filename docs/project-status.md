# Project status

The synthetic HIS source for issue #3 contains fictional departments, doctors, nurses, patients, histories, services and scheduling records. The runtime applies the source's availability and reservation rules. PostgreSQL stores patient history and nurse coverage. The existing HospitalAdapter interface remains the boundary for future HIS/FHIR integration.

The source is intended for the demo environment. Real hospital credentials, records and connectivity are outside this implementation.
