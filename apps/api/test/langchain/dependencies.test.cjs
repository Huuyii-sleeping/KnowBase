const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const {
  apiRequire,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const root = path.resolve(__dirname, '../../../..');
const versions = {
  '@langchain/core': '1.5.1',
  '@langchain/openai': '1.8.6',
  '@langchain/ollama': '1.3.1',
  '@langchain/textsplitters': '1.0.2',
  '@langchain/langgraph': '1.7.6',
  zod: '4.6.6',
};
test('stable exact versions are installed and every adapter resolves the same core and Zod instance', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, 'apps/api/package.json')),
  );
  const corePath = fs.realpathSync(apiRequire.resolve('@langchain/core'));
  const zodPath = fs.realpathSync(apiRequire.resolve('zod'));
  for (const [name, expected] of Object.entries(versions)) {
    assert.equal(manifest.dependencies[name], expected);
    assert.equal(apiRequire(name + '/package.json').version, expected);
    const requireFromPackage = createRequire(apiRequire.resolve(name));
    if (name.startsWith('@langchain/') && name !== '@langchain/core')
      assert.equal(
        fs.realpathSync(requireFromPackage.resolve('@langchain/core')),
        corePath,
        name,
      );
    if (
      ['@langchain/core', '@langchain/openai', '@langchain/langgraph'].includes(
        name,
      )
    )
      assert.equal(
        fs.realpathSync(requireFromPackage.resolve('zod')),
        zodPath,
        name,
      );
  }
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).engines.node,
    '>=22',
  );
  assert.equal(manifest.engines.node, '>=22');
});
test('compiled CommonJS consumes the pinned graph and Document exports', async () => {
  const { Annotation, StateGraph, START, END } = apiRequire(
    '@langchain/langgraph',
  );
  const { Document } = apiRequire('@langchain/core/documents');
  const state = Annotation.Root({ value: Annotation() });
  const graph = new StateGraph(state)
    .addNode('pass', (s) => ({ value: s.value }))
    .addEdge(START, 'pass')
    .addEdge('pass', END)
    .compile();
  const doc = new Document({
    id: 'chunk',
    pageContent: 'text',
    metadata: { generation: 'generation' },
  });
  const result = await graph.invoke({ value: doc }, { recursionLimit: 3 });
  assert.equal(result.value.id, 'chunk');
  assert.equal(result.value.metadata.generation, 'generation');
});
