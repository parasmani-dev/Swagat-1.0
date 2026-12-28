import { hospitalFixture } from '../hospital/synthetic-fixtures.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createVoicePinAccess } from './voice-pin.mjs';

export const hashToken = token => createHash('sha256').update(token).digest('hex');

// Only the synthetic development environment uses a fixed code.
export function createDemoVerificationProvider() {
  return {
    async start() { return 'demo:' + randomUUID(); },
    async verify({ reference, code }) { return reference.startsWith('demo:') && code === '123456'; },
  };
}

export function createPostgresAccess(pool, { provider, serviceToken, receptionPinToken, reject, canAssignExotel }) {
  const fields = `case_id AS "caseId", summary, priority, call_id AS "callId", status, assignee_id AS "assigneeId",
    department_id AS "departmentId", browser_started_at AS "browserStartedAt", browser_ended_at AS "browserEndedAt",
    requested_at AS "requestedAt", assigned_at AS "assignedAt", accepted_at AS "acceptedAt", resolved_at AS "resolvedAt"`;
  const failVerification = () => reject(401, 'VERIFICATION_FAILED', 'Verification failed.');
  return {
    ...createVoicePinAccess(pool, reject, hashToken, serviceToken),
    async authenticate(token, role, callId) {
      if (role === 'pin-reception') {
        if (receptionPinToken && receptionPinToken !== serviceToken && token === receptionPinToken) return { id: 'reception', role };
        reject(403, 'FORBIDDEN', 'Reception PIN credentials are required.');
      }
      if (role === 'service' && token === serviceToken) return { id: 'service', role };
      if (role === 'patient') {
        const { rows } = typeof callId === 'string'
          ? await pool.query('SELECT patient_id FROM swagat_voice_calls WHERE token_hash = $1 AND call_id = $2 AND expires_at > now()', [hashToken(token), callId])
          : await pool.query('SELECT patient_id FROM swagat_sessions WHERE token_hash = $1 AND expires_at > now()', [hashToken(token)]);
        if (rows.length) return { id: rows[0].patient_id, role, voiceCall: callId };
      } else if (role !== 'service') {
        const { rows } = await pool.query('SELECT staff_id, role FROM swagat_staff WHERE token_hash = $1 AND enabled', [hashToken(token)]);
        if (rows.length && (role === 'staff' || role === rows[0].role)) return { id: rows[0].staff_id, role: rows[0].role };
      }
      reject(403, 'FORBIDDEN', 'This token cannot perform the action.');
    },
    async readVoiceMemory({ actor }) {
      const { rows } = await pool.query('SELECT summary FROM swagat_voice_memory WHERE patient_id=$1 AND expires_at>now()', [actor.id]);
      return rows[0]?.summary ?? {};
    },
    async saveVoiceMemory({ actor, body }) {
      await pool.query('DELETE FROM swagat_voice_memory WHERE expires_at <= now()');
      await pool.query(`INSERT INTO swagat_voice_memory AS m (patient_id, summary, expires_at)
        VALUES ($1, $2::jsonb, now() + interval '30 days')
        ON CONFLICT (patient_id) DO UPDATE SET
          summary = CASE WHEN EXCLUDED.summary ? 'bookedSlot' THEN EXCLUDED.summary
            ELSE (m.summary - 'stage' - 'doctorId' - 'day' - 'time' - 'departmentId') || EXCLUDED.summary END,
          expires_at = EXCLUDED.expires_at`, [actor.id, body]);
      return {ok: true};
    },
    async startVerification({ body }) {
      const db = await pool.connect();
      const challengeId = randomUUID();
      try {
        await db.query('BEGIN');
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 719))', [body.patientId]);
        const { rows: [rate] } = await db.query(`SELECT count(*)::int AS count FROM swagat_verification_challenges
          WHERE patient_id = $1 AND created_at > now() - interval '10 minutes'`, [body.patientId]);
        if (rate.count >= 5) reject(429, 'TOO_MANY_ATTEMPTS', 'Try again later.');
        const { rows: [patient] } = await db.query('SELECT mobile FROM swagat_patients WHERE patient_id = $1', [body.patientId]);
        let reference = null;
        let providerFailed = false;
        if (patient) {
          try {
            reference = await provider.start({ mobile: patient.mobile, challengeId });
            if (typeof reference !== 'string' || !reference) providerFailed = true;
          } catch { providerFailed = true; }
        }

        await db.query(`INSERT INTO swagat_verification_challenges (challenge_id, patient_id, provider_reference, expires_at)
          VALUES ($1, $2, $3, now() + interval '5 minutes')`, [challengeId, body.patientId, providerFailed ? null : reference]);
        await db.query('COMMIT');
        return { challengeId };
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally { db.release(); }
    },
    async verifyPatient({ body }) {
      const db = await pool.connect();
      let session;
      try {
        await db.query('BEGIN');
        const { rows: [challenge] } = await db.query(`SELECT * FROM swagat_verification_challenges
          WHERE challenge_id = $1 AND expires_at > now() AND NOT consumed FOR UPDATE`, [body.challengeId]);
        if (!challenge) failVerification();
        if (challenge.attempts >= 3) reject(429, 'TOO_MANY_ATTEMPTS', 'Start a new challenge.');
        await db.query('UPDATE swagat_verification_challenges SET attempts = attempts + 1 WHERE challenge_id = $1', [body.challengeId]);
        const { rows: [patient] } = await db.query('SELECT mobile FROM swagat_patients WHERE patient_id = $1', [challenge.patient_id]);
        let verified = false;
        if (patient && challenge.provider_reference) {
          try { verified = await provider.verify({ mobile: patient.mobile, reference: challenge.provider_reference, code: body.code }) === true; }
          catch { verified = false; }
        }
        if (verified) {
          const { rowCount } = await db.query(`UPDATE swagat_verification_challenges SET consumed = true
            WHERE challenge_id = $1 AND expires_at > clock_timestamp()`, [body.challengeId]);
          if (rowCount) {
            const accessToken = randomBytes(32).toString('base64url');
            await db.query('INSERT INTO swagat_sessions VALUES ($1, $2, now() + interval \'1 hour\')', [hashToken(accessToken), challenge.patient_id]);

            session = { accessToken, patientId: challenge.patient_id };
          }
        }
        await db.query('COMMIT');
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally { db.release(); }
      if (!session) failVerification();
      return session;
    },
    async createEscalation({ body }) {
      if (body.departmentId && !hospitalFixture.departments.some(d => d.departmentId === body.departmentId)) reject(400, 'INVALID_DEPARTMENT', 'Choose a hospital department.');
      const { rows } = await pool.query(`INSERT INTO swagat_escalations
        (case_id, summary, priority, call_id, status, assignee_id, department_id, browser_started_at, requested_at)
        VALUES ($1,$2,$3,$4,'OPEN',NULL,$5,$6,now()) RETURNING ${fields}`,
        [randomUUID(), body.summary, body.priority, body.callId, body.departmentId ?? null, body.browserStartedAt ?? null]);
      return rows[0];
    },
    async endBrowserHandoff({ body }) {
      await pool.query(`UPDATE swagat_escalations SET browser_ended_at = now()
        WHERE call_id = $1 AND browser_started_at IS NOT NULL AND browser_ended_at IS NULL`, [body.callId]);
      return {ok: true};
    },
    async cancelBrowserHandoff({ body }) {
      const { rowCount } = await pool.query(`UPDATE swagat_escalations
        SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, now()),
            browser_cancelled_at = COALESCE(browser_cancelled_at, now()),
            summary = 'Staff assistance withdrawn by the browser caller.'
        WHERE call_id = $1 AND browser_started_at IS NOT NULL
          AND (status = 'OPEN' OR browser_cancelled_at IS NOT NULL)`,
      [body.callId]);
      if (!rowCount) reject(409, 'CASE_STATE_CONFLICT', 'No open browser staff request to cancel.');
      return {ok: true};
    },
    async listEscalations({ actor }) {
      if (actor.role === 'supervisor') return (await pool.query(`SELECT ${fields} FROM swagat_escalations ORDER BY case_id`)).rows;
      if (actor.role === 'triage') return (await pool.query(`SELECT ${fields} FROM swagat_escalations WHERE assignee_id = $1 ORDER BY case_id`, [actor.id])).rows;
      reject(403, 'FORBIDDEN', 'This role cannot view triage cases.');
    },
    async getVoiceEscalation({ params }) {
      const { rows: [record] } = await pool.query(`SELECT ${fields} FROM swagat_escalations WHERE case_id = $1`, [params.caseId]);
      if (!record) reject(404, 'NOT_FOUND', 'Case unavailable.');
      return record;
    },
    async assignEscalation({ params, body }) {
      const {rows:[item]}=await pool.query('SELECT call_id FROM swagat_escalations WHERE case_id=$1',[params.caseId]);
      if (!item) reject(404, 'NOT_FOUND', 'Record unavailable.');
      if (item.call_id.startsWith('exotel:') && !await canAssignExotel?.(body.assigneeId)) {
        reject(409, 'EXOTEL_NURSE_UNAVAILABLE', 'Assign this call to the designated nurse while available for Exotel calls.');
      }
      const { rows } = await pool.query(`UPDATE swagat_escalations SET assignee_id = $2, status = 'ASSIGNED', assigned_at = now()
        WHERE case_id = $1 AND status = 'OPEN' AND EXISTS (SELECT 1 FROM swagat_staff WHERE staff_id = $2 AND role = 'triage' AND enabled AND (swagat_escalations.department_id IS NULL OR swagat_escalations.department_id = ANY(coverage_departments)))
        RETURNING ${fields}`, [params.caseId, body.assigneeId]);
      if (rows.length) return rows[0];
      const { rowCount } = await pool.query('SELECT 1 FROM swagat_escalations WHERE case_id = $1', [params.caseId]);
      if (!rowCount) reject(404, 'NOT_FOUND', 'Record unavailable.');
      const assignee = await pool.query("SELECT 1 FROM swagat_staff WHERE staff_id = $1 AND role = 'triage' AND enabled", [body.assigneeId]);
      if (!assignee.rowCount) reject(400, 'INVALID_ASSIGNEE', 'Choose a triage nurse.');
      reject(409, 'CASE_STATE_CONFLICT', 'Assign an open case.');
    },
    async updateEscalationStatus({ params, actor, body }) {
      const previous = body.status === 'ACCEPTED' ? 'ASSIGNED' : 'ACCEPTED';
      const { rows } = await pool.query(`UPDATE swagat_escalations SET status = $3,
        accepted_at = CASE WHEN $3 = 'ACCEPTED' THEN now() ELSE accepted_at END,
        resolved_at = CASE WHEN $3 = 'RESOLVED' THEN now() ELSE resolved_at END
        WHERE case_id = $1 AND assignee_id = $2 AND status = $4 RETURNING ${fields}`,
        [params.caseId, actor.id, body.status, previous]);
      if (rows.length) return rows[0];
      const { rowCount } = await pool.query('SELECT 1 FROM swagat_escalations WHERE case_id = $1 AND assignee_id = $2', [params.caseId, actor.id]);
      if (!rowCount) reject(404, 'NOT_FOUND', 'Record unavailable.');
      reject(409, 'CASE_STATE_CONFLICT', 'Invalid case transition.');
    },
  };
}
