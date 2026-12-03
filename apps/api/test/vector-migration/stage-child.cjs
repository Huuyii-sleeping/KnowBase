const { runtime } = require('./environment.cjs');
if (!process.send) throw Error('Private IPC required');
process.once('message', async ({ endpoints, space, doc, rows, generation }) => {
  try {
    const r = await runtime(endpoints, space);
    await r.gateway.stageChunks(doc.id, generation, rows, doc);
    process.send({ event: 'staged-before-activation' });
    // Parent deliberately kills the process here; no cleanup/finally can run.
    setInterval(() => {}, 1000);
  } catch {
    process.send({ event: 'failed' });
    process.exitCode = 1;
  }
});
