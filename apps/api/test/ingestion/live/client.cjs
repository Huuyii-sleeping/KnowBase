const assert = require('node:assert/strict');
async function login(baseUrl, env) {
  const actors = {};
  for (const role of ['owner', 'admin', 'reader', 'outsider']) {
    const response = await fetch(baseUrl + '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'acceptance-' + role,
        password: env.password,
      }),
      signal: AbortSignal.timeout(30000),
    });
    assert.equal(response.status, 201);
    const token = (await response.json()).accessToken;
    actors[role] = async (method, route, data, expected) => {
      const form = data instanceof FormData;
      const result = await fetch(baseUrl + '/api/v1' + route, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          ...(data === undefined || form
            ? {}
            : { 'Content-Type': 'application/json' }),
        },
        body:
          data === undefined
            ? undefined
            : form
              ? data
              : JSON.stringify(data),
        signal: AbortSignal.timeout(65000),
      });
      const bytes = Buffer.from(await result.arrayBuffer());
      const body =
        !route.startsWith('/storage/object?') &&
        result.headers.get('content-type')?.includes('application/json') &&
        bytes.length
          ? JSON.parse(bytes)
          : bytes;
      if (expected !== undefined) {
        assert.equal(
          result.status,
          expected,
          `${method} ${route.split('?')[0]} unexpected HTTP ${result.status}`,
        );
        return body;
      }
      return { httpStatus: result.status, body };
    };
  }
  return actors;
}
module.exports = { login };
