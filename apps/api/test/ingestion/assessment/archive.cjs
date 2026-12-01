const assert = require('node:assert/strict');
const path = require('node:path');
const {
  mkdir,
  readFile,
  writeFile,
  realpath,
} = require('node:fs/promises');
const { digest } = require('../protocol/validate.cjs');
const { score } = require('./score.cjs');
const { reviewTemplate } = require('./review.cjs');

async function newArchive(output) {
  await mkdir(path.dirname(output), { recursive: true });
  // A failed or incomplete run remains evidence; never reuse its directory.
  await mkdir(output, { recursive: false });
  return async (name, value) => {
    assert.match(name, /^[a-z][a-z0-9-]*\.json$/);
    const bytes = JSON.stringify(value, null, 2) + '\n';
    await writeFile(path.join(output, name), bytes, { flag: 'wx' });
    return { file: name, sha256: digest(bytes) };
  };
}

async function archiveAssessment(
  dataset,
  observations,
  output,
  reviews = [],
) {
  // Validate before creating artifacts; reviews bind to the exact observation.
  const result = score(dataset, observations, reviews);
  const save = await newArchive(output);
  const artifacts = {};
  artifacts.observations = await save('observations.json', observations);
  artifacts.review = await save('review.json', {
    schema: 'ingestion-semantic-review-v1',
    rows: observations.records.map(
      (record) =>
        reviews.find(
          (r) => r.id === record.id && r.repeat === record.repeat,
        ) ||
        reviewTemplate(
          dataset.questions.find((q) => q.id === record.id),
          record,
        ),
    ),
  });
  artifacts.score = await save('score.json', result);
  await save('manifest.json', {
    schema: 'ingestion-assessment-archive-v1',
    createdAt: new Date().toISOString(),
    dataset: dataset.identity,
    artifacts,
  });
  return result;
}

async function readArchive(output) {
  const root = await realpath(output);
  const manifest = JSON.parse(
    await readFile(path.join(root, 'manifest.json')),
  );
  assert.equal(manifest.schema, 'ingestion-assessment-archive-v1');
  const artifacts = {};
  for (const key of ['observations', 'review', 'score']) {
    const item = manifest.artifacts[key];
    assert.match(item.file, /^[a-z][a-z0-9-]*\.json$/);
    const file = await realpath(path.join(root, item.file));
    assert.ok(
      file.startsWith(root + path.sep),
      'Artifact escapes archive',
    );
    const bytes = await readFile(file);
    assert.equal(
      digest(bytes),
      item.sha256,
      'Archive artifact changed: ' + key,
    );
    artifacts[key] = JSON.parse(bytes);
  }
  assert.deepEqual(manifest.dataset, artifacts.observations.dataset);
  return { manifest, ...artifacts };
}
async function collectionJournal(output) {
  const save = await newArchive(output);
  const name = (record) => {
    assert.match(record.id, /^[a-z][a-z0-9-]*$/);
    assert.ok(Number.isInteger(record.repeat) && record.repeat > 0);
    return `r${record.repeat}-${record.id}`;
  };
  return {
    append: async (record) => save(name(record) + '.json', record),
    appendStage: async (record) => {
      assert.ok(['retrieval', 'answer'].includes(record.stage));
      return save(`${name(record)}-${record.stage}.json`, record);
    },
  };
}
module.exports = {
  newArchive,
  archiveAssessment,
  readArchive,
  collectionJournal,
};
