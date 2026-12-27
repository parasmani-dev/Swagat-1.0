import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createPostgresApi } from '../../apps/api/server.mjs';

export async function postgresEnvironment(t, { database = false } = {}) {
  const { Pool } = await import('pg');
  const connectionString = process.env.TEST_DATABASE_URL;
  const name = 'swagat_test_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString });
  const pools = [];
  const servers = [];
  let created = false;
  t.after(async () => {
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    for (const pool of pools) await pool.end();
    if (created) await admin.query(database ? `DROP DATABASE ${name}` : `DROP SCHEMA ${name} CASCADE`);
    await admin.end();
  });
  if (database) await admin.query(`CREATE DATABASE ${name}`);
  else await admin.query(`CREATE SCHEMA ${name}`);
  created = true;
  const url = new URL(connectionString);
  if (database) url.pathname = '/' + name;
  function pool() {
    const instance = new Pool({ connectionString: url.toString(), ...(database ? {} : { options: `-c search_path=${name}` }) });
    pools.push(instance);
    return instance;
  }
  const db = pool();
  async function start(options = {}) {
    const server = await createPostgresApi({ pool: pool(), clock: () => Date.parse('2030-01-01T00:00:00Z'), ...options });
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const request = async (path, { method = 'GET', body, token, key, voiceCall } = {}) => {
      const response = await fetch(origin + (path.startsWith('/v1/') || ['/health','/openapi.json'].includes(path) ? path : '/v1' + path), {
        method, headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(token ? { authorization: 'Bearer ' + token } : {}),
          ...(key ? { 'idempotency-key': key } : {}),
          ...(voiceCall ? { 'x-swagat-voice-call': voiceCall } : {}),
        }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, contentType: response.headers.get('content-type'), data: await response.json() };
    };
    return { origin, request };
  }
  return { db, start, name };
}
