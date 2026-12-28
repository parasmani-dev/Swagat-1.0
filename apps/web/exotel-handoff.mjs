import { randomUUID, timingSafeEqual } from 'node:crypto';

const labels = {
  ROUTINE: 'Exotel caller requested staff assistance.',
  SENSITIVE: 'Urgent Exotel request. Please contact the caller immediately.',
  EMERGENCY: 'Emergency reported on Exotel. Immediate staff attention requested.',
};

// One Render instance. A nurse must opt in and keep their signed-in desk open.
export function createExotelHandoff({ env, pool, accounts, readJson, json, checkOrigin }) {
  const secret = Buffer.from(env.SWAGAT_EXOTEL_HANDOFF_TOKEN ?? '');
  const nurseId = env.SWAGAT_EXOTEL_NURSE_ID;
  const enabled = secret.length >= 32 && Boolean(nurseId);
  let presence = null;
  const available = async () => {
    const current = presence;
    if (!enabled || !current || Date.now() >= current.until) return false;
    const session = await accounts.context(current.token);
    return presence === current && Date.now() < current.until &&
      session?.user.role === 'triage' && session.user.staffId === nurseId && !session.user.passwordChangeRequired;
  };
  const error = (res, code, message) => json(res, code, { message });
  async function handle(path, req, res, session) {
    if (path === '/exotel-handoff/availability') {
      if (!session || session.user.passwordChangeRequired) return error(res, 401, 'Sign in first.');
      if (req.method === 'GET' && session.user.role === 'supervisor') {
        return json(res, 200, { enabled, available: await available() ? [nurseId] : [] });
      }
      if (req.method === 'GET' && session.user.role === 'triage') {
        const designated = enabled && session.user.staffId === nurseId;
        return json(res, 200, { enabled: designated, available: designated && await available() });
      }
      if (req.method !== 'POST' || session.user.role !== 'triage' || session.user.staffId !== nurseId || !enabled)
        return error(res, 403, 'This nurse is not configured for the Exotel group.');
      checkOrigin(req);
      if (req.headers['x-csrf-token'] !== session.csrfToken) return error(res, 403, 'Refresh and try again.');
      const body = await readJson(req);
      if (typeof body.available !== 'boolean') return error(res, 400, 'Choose availability.');
      presence = body.available ? { token: session.token, until: Date.now() + 20000 } : null;
      return json(res, 200, { available: body.available });
    }
    if (!enabled) return error(res, 503, 'Phone handoff is not configured.');
    const provided = Buffer.from(req.headers['x-swagat-handoff'] ?? '');
    if (provided.length !== secret.length || !timingSafeEqual(provided, secret))
      return error(res, 403, 'Phone agent authorization required.');
    if (path === '/exotel-handoff/status' && req.method === 'GET') {
      const nurse = await pool.query("SELECT 1 FROM swagat_staff WHERE staff_id=$1 AND enabled AND role='triage'", [nurseId]);
      if (!nurse.rowCount) return error(res, 503, 'The configured Exotel nurse is unavailable.');
      return json(res, 200, { enabled: true });
    }
    if (req.method !== 'POST' || !['/exotel-handoff/request','/exotel-handoff/check','/exotel-handoff/missed'].includes(path))
      return error(res, 404, 'Unknown phone operation.');
    const body = await readJson(req);
    if (typeof body.callId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.callId))
      return error(res, 400, 'Invalid call reference.');
    const callId = 'exotel:' + body.callId;
    if (path === '/exotel-handoff/request') {
      if (!Object.hasOwn(labels, body.priority)) return error(res, 400, 'Invalid priority.');
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [callId]);
        const result = await db.query('SELECT case_id, priority FROM swagat_escalations WHERE call_id=$1', [callId]);
        const existing = result.rows[0];
        const caseId = existing?.case_id ?? randomUUID();
        if (!existing) {
          await db.query(`INSERT INTO swagat_escalations (case_id,call_id,summary,priority,status,requested_at)
            VALUES ($1,$2,$3,$4,'OPEN',now())`, [caseId,callId,labels[body.priority],body.priority]);
        } else if (Object.keys(labels).indexOf(body.priority) > Object.keys(labels).indexOf(existing.priority)) {
          await db.query(`UPDATE swagat_escalations SET priority=$2,summary=$3 WHERE case_id=$1 AND status<>'RESOLVED'`,
            [caseId,body.priority,labels[body.priority]]);
        }
        await db.query('COMMIT');
        return json(res, existing ? 200 : 201, { caseId });
      } catch (err) {
        await db.query('ROLLBACK');
        throw err;
      } finally { db.release(); }
    }
    if (path === '/exotel-handoff/missed') {
      await pool.query(`UPDATE swagat_escalations SET summary='Exotel nurse did not answer. Follow-up needed.'
        WHERE call_id=$1 AND status='ACCEPTED'`, [callId]);
      return json(res, 200, { ok: true });
    }
    if (typeof body.caseId !== 'string' || !/^[\da-f-]{36}$/i.test(body.caseId)) {
      return error(res, 400, 'Invalid case reference.');
    }
    const result = await pool.query(`SELECT 1 FROM swagat_escalations e JOIN swagat_staff s ON s.staff_id=e.assignee_id
      WHERE e.call_id=$1 AND e.case_id=$2 AND e.status='ACCEPTED' AND s.staff_id=$3 AND s.enabled AND s.role='triage'
        AND e.requested_at > now() - interval '60 seconds'`,
      [callId,body.caseId,nurseId]);
    return json(res, 200, { accepted: Boolean(result.rowCount && await available()) });
  }
  return {
    handle,
    canAssign: assigneeId => assigneeId === nurseId && available(),
    revoke(token) {
      if (presence?.token === token) presence = null;
    },
  };
}
