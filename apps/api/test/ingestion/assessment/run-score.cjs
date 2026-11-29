const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { dataset } = require('./dataset.cjs');
const { archiveAssessment } = require('./archive.cjs');
async function runScore(input, output, reviewFile) {
  const data = await dataset();
  const observations = JSON.parse(await readFile(input, 'utf8'));
  const review = reviewFile
    ? JSON.parse(await readFile(reviewFile, 'utf8'))
    : null;
  if (review && review.schema !== 'ingestion-semantic-review-v1')
    throw Error('Invalid semantic review schema');
  return archiveAssessment(data, observations, output, review?.rows || []);
}
if (require.main === module) {
  (async () => {
    if (!process.argv[2] || !process.argv[3])
      throw Error(
        'Usage: run-score.cjs OBSERVATIONS NEW_OUTPUT [SEMANTIC_REVIEW]',
      );
    const result = await runScore(
      path.resolve(process.argv[2]),
      path.resolve(process.argv[3]),
      process.argv[4],
    );
    console.log(
      JSON.stringify({
        status: result.status,
        acceptance: result.acceptance,
      }),
    );
    if (
      result.status !== 'question-gates-passed' ||
      result.origin !== 'actual-http'
    )
      process.exitCode = 1;
  })().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
module.exports = { runScore };
