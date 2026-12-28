import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { AccountError } from '../api/persistence/accounts.mjs';

const randomToken = () => randomBytes(32).toString('base64url');
const ticketLifetime = 30_000;
const callLifetime = 15 * 60_000;
const leaseLifetime = 12_000;
const maxCalls = 24;
const publicRoutes = /^\/(?:directory\/(?:departments|doctors|emergency)|slots)$/;
const patientReads = /^\/(?:appointments(?:\/[\w-]+)?|diagnostic-orders(?:\/[\w-]+(?:\/(?:slots|visit-options))?)?)$/;
const patientWrites = /^\/(?:appointments(?:\/[\w-]+\/(?:cancel|reschedule))?|diagnostic-orders\/[\w-]+\/(?:book|cancel|review\/reschedule))$/;
const fail = (status, code, message) => { throw new AccountError(status, code, message); };

export function createBrowserVoice({ env, accounts, apiOrigin, serviceToken, origin, readJson, json }) {
  const enabled = env.SWAGAT_BROWSER_CALLS_ENABLED === 'true';
  const secret = env.SWAGAT_BROWSER_VOICE_SECRET;
  const calls = new Map();
  let endpoint;
  if (enabled) {
    endpoint = new URL(env.SWAGAT_BROWSER_VOICE_WSS);
    if (origin.protocol !== 'https:' || endpoint.protocol !== 'wss:' || endpoint.username ||
        endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/conversation' ||
        typeof secret !== 'string' || secret.length < 32) {
      throw Error('Browser calling requires HTTPS, a WSS conversation endpoint and a shared voice service secret.');
    }
    endpoint.searchParams.set('stream', '1');
  }

  async function recordCallEnded(call) {
    if (!call.handoff) return;
    try {
      await fetch(new URL('/v1/escalations/browser-call-ended', apiOrigin), {
        method: 'POST', signal: AbortSignal.timeout(3000), redirect: 'error',
        headers: { Authorization: 'Bearer ' + serviceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({callId: call.id}),
      });
    } catch {}
  }

  function end(call) {
    if (!call || calls.get(call.requestId) !== call) return;
    calls.delete(call.requestId);
    void recordCallEnded(call);
  }

  function prune() {
    const now = Date.now();
    for (const call of calls.values()) {
      if (call.expires <= now || call.leaseUntil <= now || (!call.active && call.ticketUntil <= now)) end(call);
    }
  }
  const reap = enabled ? setInterval(prune, leaseLifetime).unref() : null;

  function patient(session) {
    if (!session) fail(401, 'AUTH_REQUIRED', 'Sign in to start a call.');
    if (session.user.role !== 'patient' || !session.user.patientId || session.user.passwordChangeRequired) {
      fail(403, 'FORBIDDEN', 'Sign in with an eligible patient account.');
    }
  }

  function trusted(request) {
    const value = Buffer.from(request.headers['x-swagat-voice-key'] ?? '');
    const expected = Buffer.from(secret);
    if (value.length !== expected.length || !timingSafeEqual(value, expected)) {
      fail(403, 'FORBIDDEN', 'Voice service authentication required.');
    }
  }

  async function validate(call) {
    const session = call && await accounts.context(call.accountToken);
    if (!session || !call.active || calls.get(call.requestId) !== call || session.user.id !== call.owner ||
        session.user.patientId !== call.patientId || session.user.role !== 'patient' ||
        session.user.passwordChangeRequired || call.expires <= Date.now() || call.leaseUntil <= Date.now()) {
      fail(403, 'CALL_EXPIRED', 'The call has expired.');
    }
    return session;
  }

  async function internal(path, request, response) {
    trusted(request);
    const body = await readJson(request);
    if (path === 'claim') {
      const call = typeof body.ticket === 'string' && [...calls.values()].find(entry => entry.ticket === body.ticket);
      if (!call || call.active) fail(403, 'CALL_EXPIRED', 'Start a new call.');
      // Consume before awaiting the account lookup so parallel claims cannot reuse the ticket.
      call.ticket = null;
      call.active = true;
      call.leaseUntil = Date.now() + leaseLifetime;
      try { await validate(call); } catch (error) { end(call); throw error; }
      return json(response, 200, { callId: call.id });
    }
    const call = typeof body.callId === 'string' && [...calls.values()].find(entry => entry.id === body.callId);
    if (path === 'release') {
      end(call);
      return json(response, 200, { ok: true });
    }
    const session = await validate(call);
    if (path === 'lease') {
      call.leaseUntil = Date.now() + leaseLifetime;
      return json(response, 200, { ok: true });
    }
    if (path !== 'api' || typeof body.path !== 'string' || !/^\/[\w/-]+(?:\?[^#]*)?$/.test(body.path)) {
      fail(404, 'NOT_FOUND', 'Voice route unavailable.');
    }
    const target = new URL('/v1' + body.path, apiOrigin);
    const route = target.pathname.slice(3);
    const method = body.method;
    const staff = method === 'POST' &&
      ['/escalations', '/escalations/browser-call-ended', '/escalations/browser-call-cancel'].includes(route);
    const allowed = staff || (method === 'GET' && (publicRoutes.test(route) || patientReads.test(route))) ||
      (method === 'POST' && patientWrites.test(route));
    if (!allowed) fail(403, 'FORBIDDEN', 'This action is unavailable by voice.');
    const headers = { Authorization: 'Bearer ' + (staff ? serviceToken : session.token) };
    if (body.key && typeof body.key === 'string' && body.key.length <= 128) headers['Idempotency-Key'] = body.key;
    let payload;
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(staff ? { ...body.data, callId: call.id } : body.data ?? {});
    }
    const upstream = await fetch(target, { method, headers, body: payload, signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (route === '/escalations' && upstream.ok) {
      call.handoff = true;
      if (calls.get(call.requestId) !== call) void recordCallEnded(call);
    }
    return json(response, upstream.status, await upstream.json());
  }

  return {
    enabled,
    async handle(path, request, response, session) {
      if (request.method !== 'POST') fail(405, 'METHOD_NOT_ALLOWED', 'Use POST.');
      if (!enabled) fail(503, 'VOICE_UNAVAILABLE', 'Browser calling is unavailable.');
      prune();
      if (path.startsWith('/browser-voice/internal/')) return internal(path.slice('/browser-voice/internal/'.length), request, response);
      patient(session);
      if (request.headers.origin !== origin.origin || request.headers['x-csrf-token'] !== session.csrfToken) {
        fail(403, 'CSRF_REJECTED', 'Reload the page and try again.');
      }
      const body = await readJson(request);
      if (typeof body.callId !== 'string' || !/^[\da-f-]{36}$/i.test(body.callId)) {
        fail(400, 'INVALID_CALL', 'Invalid call identifier.');
      }
      const current = calls.get(body.callId);
      if (current && (current.owner !== session.user.id || current.accountToken !== session.token)) {
        fail(404, 'NOT_FOUND', 'Call unavailable.');
      }
      if (path === '/browser-voice/end') {
        end(current);
        return json(response, 200, { ok: true });
      }
      if (path !== '/browser-voice/start') fail(404, 'NOT_FOUND', 'Call route unavailable.');
      if (current?.ticket) return json(response, 200, { url: endpoint.href, ticket: current.ticket });
      if ([...calls.values()].some(call => call.owner === session.user.id)) {
        fail(409, 'CALL_ACTIVE', 'End your other browser call first.');
      }
      if (calls.size >= maxCalls) fail(503, 'VOICE_BUSY', 'Browser calling is busy. Try again shortly.');
      const now = Date.now();
      const pending = { requestId: body.callId, id: randomUUID(), owner: session.user.id, patientId: session.user.patientId,
        accountToken: session.token, ticket: null, ticketUntil: now + ticketLifetime, expires: now + callLifetime,
        leaseUntil: now + ticketLifetime, active: false };
      calls.set(body.callId, pending);
      try {
        await accounts.limit('browser-voice:' + session.user.id, 6);
        if (calls.get(body.callId) !== pending || pending.ticketUntil <= Date.now()) {
          fail(409, 'CALL_EXPIRED', 'The call was ended before it connected.');
        }
        pending.ticket = randomToken();
        return json(response, 201, { url: endpoint.href, ticket: pending.ticket });
      } catch (error) {
        end(pending);
        throw error;
      }
    },
    shutdown() {
      clearInterval(reap);
      for (const call of calls.values()) end(call);
    },
  };
}
