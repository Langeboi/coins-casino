// Small fetch wrapper with timeout and readable errors.
async function request(url, { method = 'GET', headers = {}, body, timeoutMs = 15000 } = {}) {
  const res = await fetch(url, {
    method, headers: body !== undefined ? { 'content-type': 'application/json', ...headers } : headers,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const err = new Error(`${method} ${new URL(url).pathname} failed: ${res.status} ${typeof data === 'object' ? JSON.stringify(data) : data}`);
    err.status = res.status;
    throw err;
  }
  return data;
}
module.exports = { request };
