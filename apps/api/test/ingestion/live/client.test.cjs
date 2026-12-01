const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { login } = require('./client.cjs');

test('authenticated adapter preserves HTTP failures, multipart bytes and original-object binary', async () => {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    calls.push({
      url: req.url,
      auth: req.headers.authorization,
      body: Buffer.concat(chunks).toString(),
    });
    if (req.url.endsWith('/auth/login')) {
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ accessToken: 'secret-token' }));
    } else if (req.url.includes('/storage/object?')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"original":true}');
    } else {
      res.writeHead(422, { 'content-type': 'application/json' });
      res.end('{"message":"rejected"}');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const actors = await login(
      `http://127.0.0.1:${server.address().port}`,
      { password: 'local-password' },
    );
    const response = await actors.reader('POST', '/rag/answer', {
      question: 'q',
      topK: 5,
    });
    assert.equal(response.httpStatus, 422);
    assert.equal(response.body.message, 'rejected');
    const original = await actors.owner(
      'GET',
      '/storage/object?key=x',
      undefined,
      200,
    );
    assert.ok(Buffer.isBuffer(original));
    assert.equal(original.toString(), '{"original":true}');
    const form = new FormData();
    form.set('file', new Blob(['document-bytes']), 'one.md');
    await actors.owner('POST', '/documents', form, 422);
    assert.ok(calls.at(-1).body.includes('document-bytes'));
    assert.equal(calls.at(-1).auth, 'Bearer secret-token');
    await assert.rejects(
      actors.reader('POST', '/rag/answer', {}, 201),
      /unexpected HTTP 422/,
    );
  } finally {
    await new Promise((r) => server.close(r));
  }
});
