const { lookup } = require('node:dns/promises');
const { performance } = require('node:perf_hooks');
const {
  publicAddress,
  webUrl,
} = require('../../../dist/src/modules/documents/parsing/web/web-url-policy.js');
const {
  WebSnapshotFetcher,
} = require('../../../dist/src/modules/documents/parsing/web/web-snapshot.fetcher.js');
async function preflight(url, options = {}) {
  const resolve = options.lookup || lookup;
  const capture =
    options.capture || ((url) => new WebSnapshotFetcher().capture(url));
  const start = performance.now();
  const entry = { url, status: 'running', addresses: [], elapsedMs: null };
  try {
    const selected = webUrl(url);
    entry.url = selected.href;
    entry.addresses = (
      await resolve(selected.hostname, { all: true, verbatim: true })
    ).map(({ address, family }) => ({
      address,
      family,
      public: publicAddress(address),
    }));
    if (!entry.addresses.length) {
      entry.status = 'blocked_dns_empty';
      return entry;
    }
    if (entry.addresses.some((address) => !address.public)) {
      entry.status = 'blocked_nonpublic_dns';
      return entry;
    }
    const snapshot = await capture(selected.href);
    entry.status = 'captured';
    entry.finalUrl = snapshot.finalUrl;
    entry.htmlBytes = Buffer.byteLength(snapshot.html);
    entry.sha256 = snapshot.sha256;
  } catch (error) {
    entry.status = 'capture_failed';
    entry.errorCode = error.code || error.name;
    entry.error = error.message;
  } finally {
    entry.elapsedMs = performance.now() - start;
  }
  return entry;
}
function readiness(entries) {
  if (!entries.length) return 'invalid_no_sources';
  if (entries.every((entry) => entry.status === 'captured'))
    return 'ready_for_lifecycle';
  if (entries.some((entry) => entry.status === 'capture_failed'))
    return 'failed_capture';
  if (entries.some((entry) => entry.status.startsWith('blocked_')))
    return 'blocked_network';
  return 'failed_capture';
}
module.exports = { preflight, readiness };
