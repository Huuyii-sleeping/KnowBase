const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  symlink,
  unlink,
} = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {
  archiveAssessment,
  readArchive,
  newArchive,
  collectionJournal,
} = require('./archive.cjs');
const { dataset } = require('./dataset.cjs');

test('collection journal saves each request before the pair and refuses retry overwrite', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'knowbase-journal-'));
  try {
    const output = path.join(temp, 'journal'),
      journal = await collectionJournal(output);
    const stage = {
      id: 'budget',
      repeat: 1,
      stage: 'retrieval',
      observation: { status: 'ok', raw: { items: [] } },
    };
    await journal.appendStage(stage);
    assert.deepEqual(
      JSON.parse(
        await readFile(path.join(output, 'r1-budget-retrieval.json')),
      ),
      stage,
    );
    await assert.rejects(journal.appendStage(stage), /EEXIST/);
    await assert.rejects(
      journal.appendStage({ ...stage, stage: '../bad' }),
    );
    await assert.rejects(
      journal.appendStage({ ...stage, id: '../../bad' }),
    );
    await journal.append({
      id: 'budget',
      repeat: 1,
      answer: { status: 'error' },
    });
    assert.equal(
      JSON.parse(await readFile(path.join(output, 'r1-budget.json')))
        .answer.status,
      'error',
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('not-run archive roundtrips all artifacts and refuses overwrite or mutation', async () => {
  const temp = await mkdtemp(
    path.join(os.tmpdir(), 'knowbase-assessment-'),
  );
  try {
    const data = await dataset();
    const observations = {
      schema: 'ingestion-quality-observations-v1',
      dataset: data.identity,
      origin: 'actual-http',
      records: [],
    };
    const output = path.join(temp, 'run');
    const r = await archiveAssessment(data, observations, output);
    assert.equal(r.status, 'not-run');
    const stored = await readArchive(output);
    assert.deepEqual(stored.observations, observations);
    assert.deepEqual(stored.score, r);
    await assert.rejects(
      archiveAssessment(data, observations, output),
      /EEXIST/,
    );
    assert.equal(
      JSON.parse(await readFile(path.join(output, 'score.json'))).status,
      'not-run',
    );
    await writeFile(path.join(output, 'score.json'), '{}');
    await assert.rejects(readArchive(output), /artifact changed/);
    const second = path.join(temp, 'second');
    await archiveAssessment(data, observations, second);
    await unlink(path.join(second, 'score.json'));
    await symlink(
      path.join(output, 'score.json'),
      path.join(second, 'score.json'),
    );
    await assert.rejects(readArchive(second), /escapes archive/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('failed artifact writes leave partial evidence without publishing a valid manifest', async () => {
  const temp = await mkdtemp(
    path.join(os.tmpdir(), 'knowbase-assessment-'),
  );
  try {
    const output = path.join(temp, 'partial'),
      save = await newArchive(output);
    await save('observations.json', { records: [{ error: 'HTTP 500' }] });
    await assert.rejects(save('observations.json', {}), /EEXIST/);
    await assert.rejects(save('../escape.json', {}));
    await assert.rejects(readArchive(output), /ENOENT/);
    assert.ok(
      (
        await readFile(path.join(output, 'observations.json'), 'utf8')
      ).includes('HTTP 500'),
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
