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
    await db.query('DELETE FROM swagat_voice_pins WHERE patient_id = $1', [patientId]);
    await db.query('DELETE FROM swagat_voice_calls WHERE patient_id = $1', [patientId]);
    await db.query(`INSERT INTO swagat_pin_enrollment_grants VALUES ($1, $2, now() + interval '10 minutes')
      ON CONFLICT (patient_id) DO UPDATE SET mobile = EXCLUDED.mobile, expires_at = EXCLUDED.expires_at`,
      [patientId, mobile]);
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
  };
}
