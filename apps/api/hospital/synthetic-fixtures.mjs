export const diagnosticOrders = [
  { externalId: 'order-scan-1', patientExternalId: '100001', serviceExternalId: 'scan', orderingDoctorExternalId: 'doctor-demo', relatedReviewServiceExternalId: 'review', status: 'active', issuedAt: '2030-01-01T00:00:00Z' },
  { externalId: 'order-scan-2', patientExternalId: '100002', serviceExternalId: 'scan', orderingDoctorExternalId: 'doctor-demo', relatedReviewServiceExternalId: 'review', status: 'active', issuedAt: '2030-01-01T00:00:00Z' },
];

export const diagnosticSlots = [
  { slotId: 'scan-1', doctorId: 'scan-resource', serviceId: 'scan', startsAt: '2030-01-15T08:00:00+05:30', endsAt: '2030-01-15T08:30:00+05:30' },
  { slotId: 'scan-2', doctorId: 'scan-resource', serviceId: 'scan', startsAt: '2030-01-15T09:00:00+05:30', endsAt: '2030-01-15T09:30:00+05:30' },
  { slotId: 'review-1', doctorId: 'review-resource', serviceId: 'review', startsAt: '2030-01-15T12:00:00+05:30', endsAt: '2030-01-15T12:30:00+05:30' },
  { slotId: 'review-2', doctorId: 'review-resource', serviceId: 'review', startsAt: '2030-01-15T15:00:00+05:30', endsAt: '2030-01-15T15:30:00+05:30' },
  { slotId: 'review-3', doctorId: 'review-resource', serviceId: 'review', startsAt: '2030-01-16T10:00:00+05:30', endsAt: '2030-01-16T10:30:00+05:30' },
];
