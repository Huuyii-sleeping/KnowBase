const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { readFile } = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');
const { digest } = require('../protocol/validate.cjs');
const { newArchive } = require('../assessment/archive.cjs');
const { root } = require('../assessment/dataset.cjs');
const { fingerprint, gitState } = require('../complex-quality/trace.cjs');

function contextItems(call, sources) {
  const prompt = call.messages[0].content;
  const headers = [
    ...prompt.matchAll(
      /^\[S(\d+)\] 文档：[^\n]*，Chunk (\d+)\ndocumentId=([^\n]+)\n/gm,
    ),
  ];
  assert.ok(
    headers.length,
    'No exact document contexts in captured prompt',
  );
  return headers.map((header, index) => {
    assert.equal(
      Number(header[1]),
      index + 1,
      'Unstable source numbering',
    );
    const source = sources.find((s) => s.documentId === header[3]);
    const chunk = source?.chunks.find((c) =>
      c.id.includes(':c' + header[2] + ':'),
    );
    assert.ok(
      chunk &&
        prompt
          .slice(header.index + header[0].length)
          .startsWith(chunk.content),
      'Captured context differs from source chunk; do not guess ranges',
    );
    return {
      documentId: source.documentId,
      chunkId: chunk.id,
      content: chunk.content,
    };
  });
}
function replayPosition(calls, sources, parser) {
  let attempts = 0;
  for (const call of calls) {
    attempts++;
    const parsed = parser(
      call.response.choices[0].message.content,
      contextItems(call, sources),
    );
    if (parsed)
      return {
        attempts,
        status: parsed.status,
        answer: parsed.answer,
        validated: true,
      };
  }
  return {
    attempts,
    status: 'insufficient',
    answer: null,
    validated: false,
  };
}
function historicalParser(source) {
  const module = { exports: {} };
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require(name) {
      assert.equal(name, './answer-citation-validation');
      return require('../../../dist/src/modules/answer/answer-citation-validation.js');
    },
  });
  return module.exports.parseAnswerOutput;
}
async function replay(output) {
  const baseline = JSON.parse(
    await readFile(
      path.join(
        root,
        'docs/baselines/ingestion-live-quality-2026-11-29.json',
      ),
    ),
  );
  const artifacts = {};
  for (const name of [
    'audit',
    'sources',
    'observations',
    'modelTelemetry',
  ]) {
    const artifact = baseline.artifacts[name];
    const bytes = await readFile(path.join(root, artifact.path));
    assert.equal(
      digest(bytes),
      artifact.sha256,
      'Original baseline artifact changed: ' + name,
    );
    artifacts[name] =
      name === 'modelTelemetry'
        ? bytes.toString('utf8').trim().split('\n').map(JSON.parse)
        : JSON.parse(bytes);
  }
  const oldSource = execFileSync(
    'git',
    [
      'show',
      baseline.productionBaselineCommit +
        ':apps/api/src/modules/answer/answer-output.ts',
    ],
    { cwd: root, encoding: 'utf8' },
  );
  const oldParser = historicalParser(oldSource);
  const newParser =
    require('../../../dist/src/modules/answer/answer-output.js').parseAnswerOutput;
  const results = artifacts.audit.questions.map((entry) => {
    const calls = artifacts.modelTelemetry.filter(
      (e) => e.type === 'answer-model' && e.requestId === entry.requestId,
    );
    assert.equal(calls.length, entry.actualCalls);
    const before = replayPosition(calls, artifacts.sources, oldParser);
    const after = replayPosition(calls, artifacts.sources, newParser);
    const actual = artifacts.observations.records.find(
      (r) => r.id === entry.id && r.repeat === entry.repeat,
    ).answer.body;
    assert.equal(
      before.status,
      actual.status,
      'Historical parser did not reproduce actual status',
    );
    if (before.validated) assert.equal(before.answer, actual.answer);
    return { id: entry.id, repeat: entry.repeat, before, after };
  });
  const report = {
    schema: 'answer-output-replay-v1',
    at: new Date().toISOString(),
    git: gitState(),
    baselineCommit: baseline.productionBaselineCommit,
    baselineParserSha256: digest(oldSource),
    candidateParserSha256: digest(
      await readFile(
        path.join(root, 'apps/api/src/modules/answer/answer-output.ts'),
      ),
    ),
    tools: await fingerprint(__dirname),
    scope:
      'Exact saved baseline responses and chunk texts. No model inference, performance measurement or semantic improvement claim.',
    artifacts: Object.fromEntries(
      Object.entries(baseline.artifacts).filter(([k]) =>
        Object.hasOwn(artifacts, k),
      ),
    ),
    positions: results.length,
    beforeCalls: results.reduce((n, r) => n + r.before.attempts, 0),
    afterCalls: results.reduce((n, r) => n + r.after.attempts, 0),
    recoveredFalseRefusals: results
      .filter(
        (r) =>
          r.before.status === 'insufficient' &&
          r.after.status === 'answered',
      )
      .map(({ id, repeat }) => ({ id, repeat })),
    results,
  };
  const save = await newArchive(output);
  await save('report.json', report);
  return report;
}
if (require.main === module)
  replay(
    path.resolve(
      process.argv[2] || 'reports/answer-output-repairs/replay',
    ),
  )
    .then((r) =>
      console.log(
        JSON.stringify({
          positions: r.positions,
          beforeCalls: r.beforeCalls,
          afterCalls: r.afterCalls,
          recoveredFalseRefusals: r.recoveredFalseRefusals,
        }),
      ),
    )
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
module.exports = {
  replay,
  contextItems,
  replayPosition,
  historicalParser,
};
