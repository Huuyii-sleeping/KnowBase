const fs = require('node:fs/promises');
const path = require('node:path');
const { prepare } = require('./input.cjs');
async function evaluate(output, options = {}) {
  const { rows, corpusSha256, corpusSynthetic } = await prepare(options);
  const summary = {};
  for (const policy of ['child', 'fixed', 'dynamic']) {
    const selected = rows.filter((r) => r.policy === policy);
    summary[policy] = {};
    for (const group of [
      corpusSynthetic ? 'synthetic' : 'repository-documents',
      'legacy',
    ]) {
      const subset = selected.filter(
        (r) => r.id.startsWith('legacy-') === (group === 'legacy'),
      );
      const gold = subset.filter((r) => r.evidenceCount);
      summary[policy][group] = {
        positions: subset.length,
        answerablePositions: gold.length,
        fullEvidence: gold.filter((r) => r.fullEvidence).length,
        coveredQuotes: gold.reduce((n, r) => n + r.covered, 0),
        totalQuotes: gold.reduce((n, r) => n + r.evidenceCount, 0),
        added: subset.reduce((n, r) => n + r.added, 0),
        meanPromptBytes: subset.length
          ? Math.round(
              subset.reduce((n, r) => n + r.promptBytes, 0) / subset.length,
            )
          : 0,
      };
    }
  }
  await fs.mkdir(output, { recursive: false });
  const report = {
    schema: 'm5-context-coverage-v1',
    corpusSha256,
    corpusSynthetic,
    modelCalls: 0,
    scope:
      'Frozen primary pools; exact quote coverage, not new retrieval or answer quality.',
    summary,
    rows,
  };
  await fs.writeFile(
    path.join(output, 'report.json'),
    JSON.stringify(report, null, 2),
  );
  return report;
}
if (require.main === module)
  evaluate(path.resolve(process.argv[2]), {
    legacy: process.argv.includes('--legacy'),
    corpus: process.argv.find((x) => x.startsWith('--corpus='))?.slice(9),
  })
    .then((r) => console.log(JSON.stringify(r.summary)))
    .catch(() => {
      console.error('Parent context comparison failed');
      process.exitCode = 1;
    });
module.exports = { evaluate };
