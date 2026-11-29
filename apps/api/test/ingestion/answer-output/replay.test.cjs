const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  contextItems,
  replayPosition,
  historicalParser,
} = require('./replay.cjs');
const sources = [
  {
    documentId: 'doc',
    chunks: [{ id: 'doc:v1:c0:g', content: '原始正文。' }],
  },
];
const call = (output) => ({
  messages: [
    {
      content:
        '问题：测试\n\n[S1] 文档：标题，Chunk 0\ndocumentId=doc\n原始正文。\n\n尾部指令',
    },
  ],
  response: { choices: [{ message: { content: output } }] },
});
test('replay uses the exact numbered source text and stops at the first validated response', () => {
  const calls = [call('first'), call('repair')];
  let count = 0;
  const result = replayPosition(calls, sources, (text, items) => {
    count++;
    assert.equal(items[0].content, '原始正文。');
    return text === 'first'
      ? { status: 'answered', answer: '事实' }
      : null;
  });
  assert.equal(count, 1);
  assert.equal(result.attempts, 1);
  assert.equal(result.validated, true);
  const failed = replayPosition(calls, sources, () => null);
  assert.equal(failed.attempts, 2);
  assert.equal(failed.validated, false);
});
test('changed source text, missing source and wrong numbering fail instead of guessing', () => {
  for (const content of [
    'no sources',
    '[S2] 文档：标题，Chunk 0\ndocumentId=doc\n原始正文。',
    '[S1] 文档：标题，Chunk 0\ndocumentId=missing\n原始正文。',
    '[S1] 文档：标题，Chunk 0\ndocumentId=doc\n改过的正文',
  ]) {
    const changed = call('value');
    changed.messages[0].content = content;
    assert.throws(() => contextItems(changed, sources));
  }
});
test('historical TypeScript parser loads locally without dynamic external imports', () => {
  const parser = historicalParser(
    'export function parseAnswerOutput(value: string) {return {status:"answered",answer:value};}',
  );
  assert.equal(parser('saved', []).answer, 'saved');
  assert.throws(() =>
    historicalParser(
      'const x=require("remote-package");export const parseAnswerOutput=x;',
    ),
  );
});
