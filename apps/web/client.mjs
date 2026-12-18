// Use through web server routes during development. Keep service and staff
// credentials in server-side code. The mock API binds to loopback.
export function createApiClient({ baseUrl = 'http://127.0.0.1:4100/v1', token, fetcher = fetch } = {}) {
  return async function request(path, { method = 'GET', body, requestKey } = {}) {
    const response = await fetcher(baseUrl + path, {
      method,
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(requestKey ? { 'idempotency-key': requestKey } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.message), { status: response.status, code: result.code });
    return result;
  };
}
