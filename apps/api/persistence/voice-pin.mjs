import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const integerSetting = (name, fallback, min, max) => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error('Invalid ' + name);
  return value;
};

export function createVoicePinAccess(pool, reject, hashToken, serviceToken) {
  const limit = integerSetting('SWAGAT_PIN_ATTEMPTS', 5, 1, 10);
  const cooldown = integerSetting('SWAGAT_PIN_COOLDOWN_SECONDS', 600, 60, 86400);
  const expiry = integerSetting('SWAGAT_VOICE_CALL_SECONDS', 900, 60, 3600);
  const fail = () => reject(401, 'PIN_VERIFICATION_FAILED', 'Private PIN verification failed.');
  const requireConfiguredService = () => {
    if (!serviceToken || serviceToken === 'mock-service') reject(503, 'VOICE_DISABLED', 'Voice verification is unavailable.');
  };
  return {
    async setVoicePin({ body }) {
      const salt = randomBytes(16).toString('hex');
      const verifier = (await derive(body.pin, salt, 64)).toString('hex');
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        const result = await db.query(`INSERT INTO swagat_voice_pins (patient_id, salt, verifier)
          SELECT patient_id, $2, $3 FROM swagat_patients WHERE patient_id = $1
          ON CONFLICT (patient_id) DO UPDATE SET salt = EXCLUDED.salt, verifier = EXCLUDED.verifier,
          failures = 0, locked_until = NULL`, [body.patientId, salt, verifier]);
        if (!result.rowCount) reject(404, 'NOT_FOUND', 'Patient unavailable.');
        await db.query('DELETE FROM swagat_voice_calls WHERE patient_id = $1', [body.patientId]);
        await db.query('COMMIT');
        return { ok: true };
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally { db.release(); }
    },
    async openVoiceCall() {
      requireConfiguredService();
      const callId = randomUUID();
      await pool.query(`INSERT INTO swagat_voice_calls (call_id, expires_at)
        VALUES ($1, now() + $2::integer * interval '1 second')`, [callId, expiry]);
      return { callId };
    },
    async closeVoiceCall({ body }) {
      requireConfiguredService();
      await pool.query('DELETE FROM swagat_voice_calls WHERE call_id = $1', [body.callId]);
      return { ok: true };
    },
    async verifyVoicePin({ body }) {
      requireConfiguredService();
      const db = await pool.connect();
      let session;
      try {
        await db.query('BEGIN');
        const { rows: [pin] } = await db.query(`SELECT *, locked_until > now() AS locked
          FROM swagat_voice_pins WHERE patient_id = $1 FOR UPDATE`, [body.patientId]);
        const { rowCount } = await db.query(`SELECT 1 FROM swagat_voice_calls
          WHERE call_id = $1 AND expires_at > now() AND patient_id IS NULL FOR UPDATE`, [body.callId]);
        if (!rowCount) fail();
        if (pin?.locked) reject(429, 'PIN_COOLDOWN', 'Try again later.');
        const derived = await derive(body.pin, pin?.salt ?? '00000000000000000000000000000000', 64);
        if (pin && timingSafeEqual(derived, Buffer.from(pin.verifier, 'hex'))) {
          const accessToken = randomBytes(32).toString('base64url');
          const updated = await db.query(`UPDATE swagat_voice_calls SET patient_id = $2, token_hash = $3
            WHERE call_id = $1 AND expires_at > clock_timestamp()`, [body.callId, body.patientId, hashToken(accessToken)]);
          if (updated.rowCount) session = { accessToken, patientId: body.patientId };
          await db.query('UPDATE swagat_voice_pins SET failures = 0, locked_until = NULL WHERE patient_id = $1', [body.patientId]);
        } else if (pin) {
          const failures = (pin.locked_until ? 0 : pin.failures) + 1;
          await db.query(`UPDATE swagat_voice_pins SET failures = $2, locked_until =
            CASE WHEN $2::integer >= $3::integer THEN now() + $4::integer * interval '1 second' END WHERE patient_id = $1`,
          [body.patientId, failures, limit, cooldown]);
        }
        await db.query('COMMIT');
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally { db.release(); }
      if (!session) fail();
      return session;
    },
  };
}
