// Reused from the existing Swagat hospital adapter contract.
/**
 * Swagat Hospital Adapter Contract
 *
 * Translates external hospital source IDs and records (e.g., Apollo HIS/FHIR or
 * a synthetic sandbox) into Swagat's canonical patient, order, availability,
 * booking, and report interfaces.
 */

export interface AdapterPatient {
  externalId: string;
  displayName: string;
  dob?: string | null;
  preferredLanguage: 'en' | 'hi' | 'hinglish' | 'kn';
  identifiers: Array<{
    type: 'mrn' | 'phone' | 'email' | 'national_id';
    value: string;
    verified: boolean;
    sharedPhone?: boolean;
  }>;
  synthetic: boolean;
}

export interface AdapterDiagnosticOrder {
  externalId: string;
  patientExternalId: string;
  serviceExternalId: string;
  orderingDoctorExternalId: string;
  relatedReviewServiceExternalId?: string;
  requiredOrderExternalIds?: string[];
  status: 'active' | 'completed' | 'cancelled';
  issuedAt: string;
}

export interface AdapterAvailabilitySlot {
  externalId: string;
  resourceExternalId: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
  status: 'available' | 'held' | 'booked' | 'blocked' | 'expired';
}

export interface AdapterBookingRequest {
  idempotencyKey: string;
  patientExternalId: string;
  items: Array<{
    slotExternalId: string;
    resourceExternalIds: string[];
    serviceExternalId: string;
    startsAt: string;
    endsAt: string;
  }>;
}

export interface AdapterBookingOutcome {
  idempotencyKey: string;
  state: 'confirmed' | 'partial' | 'unknown' | 'rejected';
  savedBookings: Array<{
    bookingRef: string;
    serviceExternalId: string;
    slotExternalId: string;
    startsAt: string;
    endsAt: string;
  }>;
  failureCode?: string;
  failureMessage?: string;
}

export interface AdapterReportStatus {
  orderExternalId: string;
  status:
    | 'ORDERED'
    | 'SCHEDULED'
    | 'SAMPLE_COLLECTED'
    | 'IN_PROGRESS'
    | 'PROCESSING'
    | 'DELAYED'
    | 'READY'
    | 'REQUIRES_STAFF_REVIEW'
    | 'CANCELLED';
  procedureEndAt?: string | null;
  expectedReadyAt?: string | null;
  actualReadyAt?: string | null;
  delayReason?: string | null;
  updatedAt: string;
  isEstimate: boolean;
}

export interface HospitalAdapter {
  readonly adapterName: string;
  readonly supportsLinkedBooking: boolean;

  getPatient(externalId: string): Promise<AdapterPatient | null>;
  getOrder(externalId: string): Promise<AdapterDiagnosticOrder | null>;
  listAvailability(resourceExternalId: string, date: string): Promise<AdapterAvailabilitySlot[]>;
  createBooking(request: AdapterBookingRequest): Promise<AdapterBookingOutcome>;
  reconcileBooking(idempotencyKey: string): Promise<AdapterBookingOutcome | null>;
  getReportStatus(orderExternalId: string): Promise<AdapterReportStatus | null>;
  cancelBooking(bookingRef: string, reason: string): Promise<{ cancelled: boolean }>;
}

/**
 * Explicit Apollo-to-Swagat field mapping specification.
 * Used as the contract for implementing ApolloHospitalAdapter once Apollo
 * sandbox OpenAPI / SQL / CSV contracts are supplied.
 */
export const APOLLO_TO_SWAGAT_FIELD_MAP = {
  patient: {
    apolloSource: 'PENDING_APOLLO_CONTRACT (fallback: synthetic patient_returning)',
    swagatTarget: 'HospitalPatient + PatientIdentifier',
    notes: 'Phone number alone never grants record access; requires DOB/challenge.',
  },
  order: {
    apolloSource: 'PENDING_APOLLO_CONTRACT (fallback: DiagnosticOrder)',
    swagatTarget: 'DiagnosticOrder + AppointmentDependency',
    notes: 'Links clinician scan/lab order to required review service & buffer.',
  },
  availability: {
    apolloSource: 'PENDING_APOLLO_CONTRACT (fallback: AppointmentSlot + SlotHold)',
    swagatTarget: 'AppointmentSlot',
    notes: 'Reconciled against active holds and configured resource capacity.',
  },
  booking: {
    apolloSource: 'PENDING_APOLLO_CONTRACT (fallback: HospitalRemoteOperation)',
    swagatTarget: 'HospitalAppointment + HospitalRemoteOperation',
    notes: 'Requires idempotencyKey lookup before retry after timeout.',
  },
  report: {
    apolloSource: 'PENDING_APOLLO_CONTRACT (fallback: DiagnosticReport + ReportDelayEvent)',
    swagatTarget: 'DiagnosticReport',
    notes: 'Administrative readiness timestamps only; no clinical findings.',
  },
} as const;
