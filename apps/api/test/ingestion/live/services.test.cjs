const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { ModelServices, stop } = require('./services.cjs');

test('owned model processes stop cleanly, repeated cleanup is harmless and missing paths fail before launch', async () => {
  const child = spawn(process.execPath, [
    '-e',
    'setInterval(()=>{},1000)',
  ]);
  await new Promise((r, j) => {
    child.once('spawn', r);
    child.once('error', j);
  });
  const services = new ModelServices();
  services.children.push(child);
  await services.close();
  assert.ok(child.exitCode !== null || child.signalCode !== null);
  await services.close();
  await stop(undefined);
  await assert.rejects(
    new ModelServices().start('/unused', '/unused', {}),
    /Missing explicit/,
  );
});
