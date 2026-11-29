const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  mkdtemp,
  cp,
  readFile,
  writeFile,
  rm,
  symlink,
} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  localFile,
  validateCorpus,
  validateProtocol,
} = require('./validate.cjs');
const { buildFreeze, verifyFreeze, compareFreeze } = require('./freeze.cjs');
const directory = path.resolve(
  __dirname,
  '../../../../../benchmarks/ingestion-acceptance-v1',
);
async function fixture(work) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'knowbase-protocol-'));
  try {
    await cp(directory, path.join(temp, 'corpus'), { recursive: true });
    return await work(path.join(temp, 'corpus'), temp);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
async function alter(dir, file, edit) {
  const p = path.join(dir, file),
    value = JSON.parse(await readFile(p, 'utf8'));
  edit(value);
  await writeFile(p, JSON.stringify(value));
}
test('new synthetic corpus has complete answerable evidence and explicit negative cases', async () => {
  assert.deepEqual(await validateCorpus(directory), {
    documents: 8,
    questions: 16,
    answered: 13,
    insufficient: 3,
  });
});
test('unknown, fabricated and inaccessible gold evidence is rejected', async () => {
  for (const replacement of [
    { document: 'absent', quote: 'body' },
    { document: '02-approved-change', quote: '不存在的批准' },
    { document: '08-private', quote: 'CY-VERIFY-6382' },
  ])
    await fixture(async (dir) => {
      await alter(dir, 'questions.json', (q) => {
        q.cases[0].evidence = [replacement];
      });
      await assert.rejects(() => validateCorpus(dir));
    });
});
test('duplicate question IDs and incomplete answered annotations fail validation', async () => {
  for (const edit of [
    (q) => {
      q.cases[1].id = q.cases[0].id;
    },
    (q) => {
      q.cases[0].requiredFacts = [];
    },
    (q) => {
      q.cases[0].evidence = [];
    },
  ])
    await fixture(async (dir) => {
      await alter(dir, 'questions.json', edit);
      await assert.rejects(() => validateCorpus(dir));
    });
});
test('negative sentinel must exist in a restricted document', async () => {
  await fixture(async (dir) => {
    await alter(dir, 'questions.json', (q) => {
      q.cases.at(-1).forbiddenAnswerSpans = ['invented sentinel'];
    });
    await assert.rejects(() => validateCorpus(dir), /Negative sentinel/);
  });
});
test('relative traversal, absolute paths and symlinks outside corpus are rejected', async () => {
  await fixture(async (dir, temp) => {
    await writeFile(path.join(temp, 'outside'), 'not corpus');
    await symlink(path.join(temp, 'outside'), path.join(dir, 'escape'));
    for (const file of ['../outside', path.join(temp, 'outside'), 'escape'])
      await assert.rejects(() => localFile(dir, file));
  });
});
test('protocol cannot silently promote exploration to a production SLA or permit model fallback', async () => {
  const p = JSON.parse(
    await readFile(path.join(directory, 'protocol.json'), 'utf8'),
  );
  validateProtocol(p);
  for (const edit of [
    (v) => {
      v.capacity.productionP95Seconds = 60;
    },
    (v) => {
      v.recovery.productionRtoSeconds = 1800;
    },
    (v) => {
      v.quality.hardGates.unauthorizedEvidence = 1;
    },
    (v) => {
      v.identities.bge.fallbackAllowedForQualityPass = true;
    },
  ]) {
    const changed = structuredClone(p);
    edit(changed);
    assert.throws(() => validateProtocol(changed));
  }
});
test('freeze contains source inputs, gold, protocol, tool and dependency fingerprints without self-reference', async () => {
  const freeze = await buildFreeze();
  assert.equal(
    freeze.baselineCommit,
    'af261439b79714d0e99c093c85ad8e7ec9f62576',
  );
  for (const file of [
    'benchmarks/ingestion-acceptance-v1/questions.json',
    'benchmarks/ingestion-acceptance-v1/protocol.json',
    'pnpm-lock.yaml',
    'apps/api/test/ingestion/protocol/validate.cjs',
  ])
    assert.match(freeze.files[file], /^[a-f0-9]{64}$/);
  assert.ok(!Object.keys(freeze.files).some((f) => f.endsWith('/freeze.json')));
});
test('checked-in freeze verifies and reports no model or production acceptance', async () => {
  const result = await verifyFreeze();
  assert.equal(result.status, 'protocol-verified');
  assert.equal(result.modelEvaluation, 'not-run');
  assert.equal(result.productionReadiness, 'not-verified');
});

test('freeze rejects changed input bytes, tool hashes, added files and baseline drift', async () => {
  const original = await buildFreeze();
  for (const edit of [
    (r) => {
      r.files['benchmarks/ingestion-acceptance-v1/questions.json'] = '0'.repeat(
        64,
      );
    },
    (r) => {
      r.files['apps/api/test/ingestion/protocol/validate.cjs'] = '0'.repeat(64);
    },
    (r) => {
      r.files['benchmarks/ingestion-acceptance-v1/documents/extra.md'] =
        '0'.repeat(64);
    },
    (r) => {
      r.baselineCommit = '0'.repeat(40);
    },
  ]) {
    const changed = structuredClone(original);
    edit(changed);
    assert.throws(() => compareFreeze(changed, original), /Frozen inputs/);
  }
});
