const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { setTimeout: pause } = require('node:timers/promises');
const { distribution } = require('./metrics.cjs');

async function searchAndLocate(actors, document, fact) {
  async function search(actor) {
    return actor('POST', '/search/hybrid', { query: fact, topK: 5 }, 201);
  }
  const result = await search(actors.reader);
  const hit = result.items.find(
    (item) => item.documentId === document.id && item.content?.includes(fact),
  );
  assert.ok(
    hit?.sourceReference,
    'Expected a version-bound source for ' + fact,
  );
  const route =
    '/documents/' +
    document.id +
    '/source?' +
    new URLSearchParams(hit.sourceReference);
  const source = await actors.reader('GET', route);
  assert.equal(source.version, document.version);
  assert.equal(source.storageKey, document.storageKey);
  return { source, route, search };
}

async function verifyLongSource(actors, document, fact, parser) {
  const probe = await searchAndLocate(actors, document, fact);
  const location = probe.source.location;
  if (parser === 'native') {
    assert.equal(location.kind, 'sheet');
    assert.equal(location.sheet, 'Manifest');
    assert.match(location.cellRange, /:C1001$/);
  } else {
    assert.deepEqual(location, { kind: 'original' });
  }
  const denied = await probe.search(actors.outsider);
  assert.ok(denied.items.every((item) => item.documentId !== document.id));
  await actors.outsider('GET', probe.route, undefined, 403);
  return location;
}

async function sustainedSearch(actors, document, fact, location, report) {
  report.source = location;
  const requests = [];
  const running = new Set();
  const intervalMs = 2000;
  const slots = 120;
  const maxInFlight = 8;
  const start = performance.now();
  report.planned = slots;
  report.intervalMs = intervalMs;
  report.windowMs = intervalMs * slots;
  report.peakInFlight = 0;
  report.dropped = 0;
  report.missedSchedule = 0;
  report.requests = requests;
  for (let slot = 0; slot < slots; slot++) {
    const scheduledAt = start + slot * intervalMs;
    const wait = scheduledAt - performance.now();
    if (wait > 0) await pause(wait);
    // Expired arrival slots must not become a burst after host sleep.
    if (performance.now() - scheduledAt >= intervalMs) {
      report.missedSchedule++;
      continue;
    }
    if (running.size === maxInFlight) {
      report.dropped++;
      continue;
    }
    const sentAt = performance.now();
    const request = { slot, startedMs: sentAt - start };
    requests.push(request);
    const task = searchAndLocate(actors, document, fact)
      .then(({ source }) => {
        assert.deepEqual(source.location, location);
        request.status = 'passed';
      })
      .catch((error) => {
        request.status = 'failed';
        request.error = error.message;
      })
      .finally(() => {
        request.elapsedMs = performance.now() - sentAt;
        running.delete(task);
      });
    running.add(task);
    report.peakInFlight = Math.max(report.peakInFlight, running.size);
  }
  const lastWait = start + report.windowMs - performance.now();
  if (lastWait > 0) await pause(lastWait);
  report.inFlightAtStop = running.size;
  const drainStarted = performance.now();
  await Promise.all(running);
  report.drainMs = performance.now() - drainStarted;
  report.latencyMs = distribution(requests.map(({ elapsedMs }) => elapsedMs));
  report.passed = requests.filter(({ status }) => status === 'passed').length;
  assert.equal(
    report.missedSchedule,
    0,
    'Arrival slots missed due to scheduling delays',
  );
  assert.equal(report.dropped, 0);
  assert.equal(report.passed, slots);
}

module.exports = { sustainedSearch, verifyLongSource };
