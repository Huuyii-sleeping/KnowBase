const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const sha = (value) => createHash('sha256').update(value).digest('hex');
function frozenContexts(report, corpus, prompts, caseIds) {
  assert.ok(
    Array.isArray(caseIds) &&
      caseIds.length &&
      new Set(caseIds).size === caseIds.length,
  );
  return caseIds.map((id) => {
    const item = corpus.cases.find((c) => c.id === id);
    const record = report.records.find(
      (r) => r.round === 1 && r.queryId === id && r.trace?.bgeSelected,
    );
    assert.ok(item && record, 'Unknown case or missing actual BGE context');
    const items = record.trace.context.items;
    const baseline = record.trace.context.prompt;
    const date = /当前参考日期（UTC）：\d{4}-\d{2}-\d{2}。/;
    assert.ok(date.test(baseline));
    const candidate = prompts
      .build(item.question, items)
      .replace(date, baseline.match(date)[0]);
    assert.ok(
      candidate.startsWith(baseline + '\n\n'),
      'Only the appended coverage instruction may differ',
    );
    assert.ok(items.length && candidate.includes(item.question));
    return {
      id,
      items,
      baseline,
      candidate,
      contextSha256: sha(JSON.stringify(items)),
    };
  });
}
async function readInputs(inputPath, corpusPath, baselinePath) {
  const [inputBytes, corpusBytes, baselineBytes] = await Promise.all(
    [inputPath, corpusPath, baselinePath].map((p) => fs.readFile(p)),
  );
  const baseline = JSON.parse(baselineBytes);
  assert.equal(sha(inputBytes), baseline.rawReportSha256);
  assert.equal(sha(corpusBytes), baseline.plan.corpusSha256);
  return {
    report: JSON.parse(inputBytes),
    corpus: JSON.parse(corpusBytes),
    inputSha256: sha(inputBytes),
    corpusSha256: sha(corpusBytes),
  };
}
module.exports = { frozenContexts, readInputs, sha };
