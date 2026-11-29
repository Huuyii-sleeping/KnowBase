const { test } = require('node:test');
const assert = require('node:assert/strict');
const { preflight, readiness } = require('./preflight.cjs');
test('preflight reports reserved/mixed DNS without starting capture', async () => {
  for (const addresses of [
    [{ address: '198.18.0.118', family: 4 }],
    [
      { address: '1.1.1.1', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ],
  ]) {
    let calls = 0;
    const r = await preflight('https://example.com/', {
      lookup: async () => addresses,
      capture: async () => {
        calls++;
      },
    });
    assert.equal(r.status, 'blocked_nonpublic_dns');
    assert.equal(calls, 0);
    assert.equal(readiness([r]), 'blocked_network');
  }
});
test('empty DNS, DNS failure and invalid URL stay distinct from a passed web check', async () => {
  const empty = await preflight('https://example.com/', {
    lookup: async () => [],
  });
  assert.equal(empty.status, 'blocked_dns_empty');
  const failed = await preflight('https://example.com/', {
    lookup: async () => {
      throw Object.assign(Error('lookup failed'), { code: 'ENOTFOUND' });
    },
  });
  assert.equal(failed.status, 'capture_failed');
  assert.equal(failed.errorCode, 'ENOTFOUND');
  assert.equal(
    (await preflight('file:///tmp/source')).status,
    'capture_failed',
  );
  assert.equal(readiness([]), 'invalid_no_sources');
  assert.equal(readiness([failed]), 'failed_capture');
});
test('public preflight records actual capture identity without claiming lifecycle', async () => {
  let called;
  const r = await preflight('https://example.com/#fragment', {
    lookup: async () => [{ address: '1.1.1.1', family: 4 }],
    capture: async (url) => {
      called = url;
      return {
        finalUrl: url,
        html: '<p>公开事实</p>',
        sha256: 'a'.repeat(64),
      };
    },
  });
  assert.equal(called, 'https://example.com/');
  assert.equal(r.status, 'captured');
  assert.equal(r.htmlBytes, Buffer.byteLength('<p>公开事实</p>'));
  assert.equal(readiness([r]), 'ready_for_lifecycle');
  assert.equal(r.lifecyclePassed, undefined);
});
test('redirect/capture failures cannot become network-ready just because initial DNS is public', async () => {
  const r = await preflight('https://example.com/', {
    lookup: async () => [{ address: '1.1.1.1', family: 4 }],
    capture: async () => {
      throw Error('Web address is not public');
    },
  });
  assert.equal(r.status, 'capture_failed');
  assert.equal(readiness([r]), 'failed_capture');
  assert.equal(
    readiness([r, { status: 'blocked_nonpublic_dns' }]),
    'failed_capture',
  );
});
