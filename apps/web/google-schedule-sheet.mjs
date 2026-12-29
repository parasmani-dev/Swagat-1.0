import { createPrivateKey, sign } from 'node:crypto';
import { toCsv } from '../api/hospital/care-dataset.mjs';
import { AccountError } from '../api/persistence/accounts.mjs';

const tokenUrl = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const encode = object => Buffer.from(JSON.stringify(object)).toString('base64url');
const invalid = message => new AccountError(422, 'INVALID_SCHEDULE_SHEET', message);

export function scheduleSheetCsv(values, roster) {
  if (!Array.isArray(values) || !roster?.length) throw invalid('The sheet or Care roster is empty.');
  const canonical = new Map(roster.map(row => [row.slot_id, row]));
  const expected = [...Object.keys(roster[0]), 'booking_status', 'patient_id'];
  const [rawHeader, ...data] = values;
  const header = (rawHeader ?? []).map(value => String(value ?? ''));
  while (header.at(-1) === '') header.pop();
  if (header.length !== expected.length || new Set(header).size !== expected.length ||
      expected.some(key => !header.includes(key))) throw invalid('Keep the exported roster headers, including booking_status and patient_id.');
  const seen = new Set();
  let normalizedStatuses = 0;
  const rows = data.flatMap((cells, index) => {
    if (cells.every(cell => cell === '' || cell == null)) return [];
    const rowNumber = index + 2;
    if (cells.slice(header.length).some(cell => cell !== '' && cell != null)) throw invalid('Unexpected extra data on row ' + rowNumber + '.');
    const row = Object.fromEntries(header.map((key, col) => [key, String(cells[col] ?? '')]));
    const original = canonical.get(row.slot_id);
    if (!original || seen.has(row.slot_id)) throw invalid('Unknown or duplicate slot ID on row ' + rowNumber + '.');
    seen.add(row.slot_id);
    for (const key of ['start_time', 'end_time']) if (/^\d:\d{2}$/.test(row[key])) row[key] = '0' + row[key];
    if (Object.keys(original).some(key => original[key] !== row[key])) throw invalid('Roster fields changed on row ' + rowNumber + '. Restore the original slot details.');
    if (row.booking_status === 'unavailable' && !row.patient_id) {
      row.booking_status = 'blocked';
      normalizedStatuses++;
    }
    if (!['available', 'booked', 'blocked'].includes(row.booking_status) ||
        (row.booking_status === 'booked') !== Boolean(row.patient_id)) {
      throw invalid('Invalid allocation on row ' + rowNumber + '. A booked slot requires a patient ID.');
    }
    return [{ ...original, booking_status: row.booking_status, patient_id: row.patient_id }];
  });
  if (rows.length !== canonical.size) throw invalid('Keep all ' + canonical.size + ' roster slots exactly once.');
  return { csv: toCsv(rows), rows: rows.length, normalizedStatuses };
}

export function createGoogleSchedulePull(env, { fetcher = fetch, roster } = {}) {
  const id = env.SWAGAT_GOOGLE_SHEET_ID;
  const gid = env.SWAGAT_GOOGLE_SHEET_GID;
  const rawCredentials = env.SWAGAT_GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!id && !gid && !rawCredentials) return null;
  return async () => {
    let email, key;
    try {
      if (!/^[\w-]+$/.test(id ?? '') || !/^\d+$/.test(gid ?? '') || !rawCredentials) throw Error();
      const credentials = JSON.parse(rawCredentials);
      if (credentials.type !== 'service_account' || typeof credentials.client_email !== 'string') throw Error();
      email = credentials.client_email;
      key = createPrivateKey(credentials.private_key);
      if (key.asymmetricKeyType !== 'rsa') throw Error();
    } catch {
      throw new AccountError(503, 'GOOGLE_SHEET_CONFIG', 'Google Sheets configuration is incomplete or invalid. Check the Render settings.');
    }
    async function google(url, options = {}) {
      try {
        const response = await fetcher(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(10000) });
        if (!response.ok) {
          const message = response.status === 403 || response.status === 404
            ? 'Google denied access. Enable the Sheets API and share the tab’s spreadsheet with the service account as Viewer.'
            : 'Google Sheets could not complete the pull. Try again.';
          throw new AccountError(502, 'GOOGLE_SHEET_UNAVAILABLE', message);
        }
        return await response.json();
      } catch (error) {
        if (error instanceof AccountError) throw error;
        throw new AccountError(502, 'GOOGLE_SHEET_UNAVAILABLE', 'Google Sheets could not complete the pull. Try again.');
      }
    }
    const now = Math.floor(Date.now() / 1000);
    const unsigned = encode({ alg: 'RS256', typ: 'JWT' }) + '.' +
      encode({ iss: email, scope, aud: tokenUrl, iat: now, exp: now + 300 });
    const assertion = unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url');
    const token = await google(tokenUrl, { method: 'POST', body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion,
    }) });
    if (typeof token.access_token !== 'string' || !token.access_token) {
      throw new AccountError(502, 'GOOGLE_SHEET_UNAVAILABLE', 'Google did not provide a Sheets access token.');
    }
    const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + id;
    const headers = { authorization: 'Bearer ' + token.access_token };
    const metadata = await google(base + '?fields=sheets.properties(sheetId,title,gridProperties)', { headers });
    const tab = metadata.sheets?.find(sheet => String(sheet.properties.sheetId) === gid)?.properties;
    if (!tab || typeof tab.title !== 'string') throw invalid('The configured Google Sheets tab was not found.');
    if (!tab.gridProperties || tab.gridProperties.rowCount > 10000 || tab.gridProperties.columnCount > 32) {
      throw invalid('The configured tab is too large for the Care allocation import.');
    }
    const range = "'" + tab.title.replaceAll("'", "''") + "'";
    const result = await google(base + '/values/' + encodeURIComponent(range) + '?valueRenderOption=FORMATTED_VALUE', { headers });
    const slots = roster ?? (await import('../api/hospital/synthetic-fixtures.mjs')).hospitalFixture.sourceRows;
    return scheduleSheetCsv(result.values, slots);
  };
}
