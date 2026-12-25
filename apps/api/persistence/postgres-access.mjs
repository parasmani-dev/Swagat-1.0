import { hospitalFixture } from '../hospital/synthetic-fixtures.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

export const hashToken = token => createHash('sha256').update(token).digest('hex');

export function createPostgresAccess(pool, { serviceToken, reject }) {
  const fields = 'case_id AS "caseId", summary, priority, call_id AS "callId", status, assignee_id AS "assigneeId"';
  return {
    async authenticate(token, role) {
      if (role === 'service' && token === serviceToken) return { id: 'service', role };
      if (role === 'patient') {
        const { rows } = await pool.query('SELECT patient_id FROM swagat_sessions WHERE token_hash = $1 AND expires_at > now()', [hashToken(token)]);
        if (rows.length) return { id: rows[0].patient_id, role };
      } else if (role !== 'service') {
        const { rows } = await pool.query('SELECT staff_id, role FROM swagat_staff WHERE token_hash = $1 AND enabled', [hashToken(token)]);
        if (rows.length && (role === 'staff' || role === rows[0].role)) return { id: rows[0].staff_id, role: rows[0].role };
      }
      reject(403, 'FORBIDDEN', 'This token cannot perform the action.');
    },
    async signInPatient({ body }) {
      const { rows: [patient] } = await pool.query('SELECT patient_id FROM swagat_patients WHERE patient_id = $1', [body.patientId]);
      if (!patient) reject(404, 'PATIENT_UNAVAILABLE', 'Patient ID unavailable.');
      const accessToken = randomBytes(32).toString('base64url');
      await pool.query("INSERT INTO swagat_sessions VALUES ($1, $2, now() + interval '1 hour')", [hashToken(accessToken), body.patientId]);
      return { accessToken, patientId: body.patientId };
    },
    async createEscalation({ body }) {
      if (body.departmentId && !hospitalFixture.departments.some(d => d.departmentId === body.departmentId)) reject(400, 'INVALID_DEPARTMENT', 'Choose a hospital department.');
      const { rows } = await pool.query(`INSERT INTO swagat_escalations (case_id, summary, priority, call_id, status, assignee_id, department_id) VALUES ($1,$2,$3,$4,'OPEN',NULL,$5) RETURNING ${fields}`,
        [randomUUID(), body.summary, body.priority, body.callId, body.departmentId ?? null]);
      return rows[0];
    },
    async listEscalations({ actor }) {
      if (actor.role === 'supervisor') return (await pool.query(`SELECT ${fields} FROM swagat_escalations ORDER BY case_id`)).rows;
      if (actor.role === 'triage') return (await pool.query(`SELECT ${fields} FROM swagat_escalations WHERE assignee_id = $1 ORDER BY case_id`, [actor.id])).rows;
      reject(403, 'FORBIDDEN', 'This role cannot view triage cases.');
    },
    async assignEscalation({ params, body }) {
      const { rows } = await pool.query(`UPDATE swagat_escalations SET assignee_id = $2, status = 'ASSIGNED'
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
      const { rows } = await pool.query(`UPDATE swagat_escalations SET status = $3 WHERE case_id = $1 AND assignee_id = $2 AND status = $4 RETURNING ${fields}`,
        [params.caseId, actor.id, body.status, previous]);
      if (rows.length) return rows[0];
      const { rowCount } = await pool.query('SELECT 1 FROM swagat_escalations WHERE case_id = $1 AND assignee_id = $2', [params.caseId, actor.id]);
      if (!rowCount) reject(404, 'NOT_FOUND', 'Record unavailable.');
      reject(409, 'CASE_STATE_CONFLICT', 'Invalid case transition.');
    },
  };
}
