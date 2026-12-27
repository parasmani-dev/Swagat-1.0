import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { hashToken } from './postgres-access.mjs';

const derive = promisify(scrypt);

export function createPostgresPin(pool, scheduling, reject) {
  async function transaction(work) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  async function setup(db, patientId, mobile) {
    const { rowCount } = await db.query(
      'SELECT 1 FROM swagat_patients WHERE patient_id = $1 AND mobile = $2 FOR UPDATE', [patientId, mobile]);
    if (!rowCount) reject(404, 'NOT_FOUND', 'Check the patient ID and verified number on file.');
    await db.query(`INSERT INTO swagat_patient_pins (patient_id, enrollment_mobile, enrollment_until)
      VALUES ($1, $2, now() + interval '10 minutes')
      ON CONFLICT (patient_id) DO UPDATE SET enrollment_mobile = EXCLUDED.enrollment_mobile,
      enrollment_until = EXCLUDED.enrollment_until, salt = NULL, pin_hash = NULL,
      failed_attempts = 0, attempt_until = NULL`, [patientId, mobile]);
    await db.query('DELETE FROM swagat_sessions WHERE patient_id = $1', [patientId]);
    return { patientId };
  }

  return {
    async lookup(mobile, dateOfBirth) {
      const { rows } = await pool.query(`SELECT patient_id AS "patientId" FROM swagat_patients
        WHERE mobile = $1 AND date_of_birth::text = $2 LIMIT 2`, [mobile, dateOfBirth]);
      return rows;
    },
    register: (body, byPhone = false) => transaction(async db => {
      if (byPhone) {
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [body.mobile]);
        const existing = await db.query('SELECT 1 FROM swagat_patients WHERE mobile = $1 LIMIT 1', [body.mobile]);
        if (existing.rowCount) reject(409, 'POSSIBLE_DUPLICATE', 'Use returning-patient or staff support.');
      }
      const patient = await scheduling.registerPatient({ body, db });
      await setup(db, patient.patientId, body.mobile);
      return patient;
    }),
    setup: (patientId, mobile) => transaction(db => setup(db, patientId, mobile)),
    async session({ patientId, pin, mobile }, enroll) {
      const result = await transaction(async db => {
        const { rows: [record] } = await db.query(`SELECT *, enrollment_until > clock_timestamp() AS valid,
          attempt_until > clock_timestamp() AS limited FROM swagat_patient_pins WHERE patient_id = $1 FOR UPDATE`, [patientId]);
        if (!record) return null;
        if (record.limited && record.failed_attempts >= 5) reject(429, 'LOCKED', 'Try again later or contact reception.');
        if (enroll) {
          if (!record.valid || record.enrollment_mobile !== mobile) return null;
          const salt = randomBytes(16);
          const hash = await derive(pin, salt, 32);
          const { rowCount } = await db.query(`UPDATE swagat_patient_pins SET salt = $2, pin_hash = $3,
            enrollment_mobile = NULL, enrollment_until = NULL WHERE patient_id = $1
            AND enrollment_until > clock_timestamp()`, [patientId, salt, hash]);
          if (!rowCount) return null;
        } else if (!record.pin_hash || !timingSafeEqual(record.pin_hash, await derive(pin, record.salt, 32))) {
          await db.query(`UPDATE swagat_patient_pins SET failed_attempts = CASE WHEN $2 THEN failed_attempts + 1 ELSE 1 END,
            attempt_until = CASE WHEN $2 THEN attempt_until ELSE now() + interval '5 minutes' END
            WHERE patient_id = $1`, [patientId, !!record.limited]);
          return null;
        }
        await db.query('UPDATE swagat_patient_pins SET failed_attempts = 0, attempt_until = NULL WHERE patient_id = $1', [patientId]);
        const accessToken = randomBytes(32).toString('base64url');
        await db.query("INSERT INTO swagat_sessions VALUES ($1, $2, now() + interval '1 hour')", [hashToken(accessToken), patientId]);
        return { patientId, accessToken };
      });
      if (!result) reject(enroll ? 403 : 401, 'INVALID_PIN', enroll ? 'Contact reception to set up your PIN.' : 'Check your patient ID and PIN.');
      return result;
    },
  };
}
