const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { openSync, closeSync } = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { eventually } = require('../acceptance/environment.cjs');
const exec = promisify(execFile);
async function freePort() {
  const server = net.createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  return port;
}
async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  child.kill('SIGTERM');
  let timer;
  try {
    await Promise.race([
      new Promise((r) => child.once('exit', r)),
      new Promise((r) => {
        timer = setTimeout(r, 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
  }
}
class ModelServices {
  children = [];
  async start(root, output, env) {
    for (const key of [
      'QUALITY_MINERU_PYTHON',
      'QUALITY_MINERU_MODELS',
      'QUALITY_BGE_PYTHON',
      'QUALITY_BGE_MODELS',
    ])
      if (!env[key])
        throw Error('Missing explicit model runtime path: ' + key);
    await exec(
      env.QUALITY_MINERU_PYTHON,
      [
        path.join(
          root,
          'apps/api/test/ingestion/complex-quality/snapshot_runtime.py',
        ),
        env.QUALITY_MINERU_MODELS,
        path.join(output, 'mineru-snapshot.json'),
      ],
      { timeout: 120000 },
    );
    await exec(
      env.QUALITY_BGE_PYTHON,
      [
        path.join(
          root,
          'apps/api/test/ingestion/runtime-check/snapshot_bge.py',
        ),
        path.join(
          root,
          'services/reranker/knowbase_reranker/manifest.json',
        ),
        env.QUALITY_BGE_MODELS,
        path.join(output, 'bge-snapshot.json'),
      ],
      { timeout: 120000 },
    );
    const bgePort = await freePort(),
      mineruPort = await freePort();
    const launch = (name, command, args, extras) => {
      const fd = openSync(path.join(output, name + '.log'), 'wx');
      try {
        const child = spawn(command, args, {
          cwd: root,
          env: { ...process.env, ...extras, PYTHONDONTWRITEBYTECODE: '1' },
          stdio: ['ignore', fd, fd],
        });
        this.children.push(child);
        child.on('error', () => {});
        return child;
      } finally {
        closeSync(fd);
      }
    };
    const bge = launch(
      'bge',
      env.QUALITY_BGE_PYTHON,
      [
        '-m',
        'knowbase_reranker',
        '--model-root',
        env.QUALITY_BGE_MODELS,
        '--port',
        String(bgePort),
      ],
      {
        PYTHONPATH: path.join(root, 'services/reranker'),
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1',
      },
    );
    const mineru = launch(
      'mineru',
      path.join(path.dirname(env.QUALITY_MINERU_PYTHON), 'mineru-kit'),
      [
        'api-server',
        '--host',
        '127.0.0.1',
        '--port',
        String(mineruPort),
        '--tier',
        'flash',
        '--disable-image-analysis',
        '--upload-dir',
        path.join(output, 'mineru-tasks'),
      ],
      {},
    );
    this.addresses = {
      MINERU_BASE_URL: `http://127.0.0.1:${mineruPort}`,
      BGE_RERANK_URL: `http://127.0.0.1:${bgePort}`,
    };
    for (const [child, url] of [
      [bge, this.addresses.BGE_RERANK_URL + '/health'],
      [mineru, this.addresses.MINERU_BASE_URL + '/openapi.json'],
    ])
      await eventually(
        async () => {
          if (child.exitCode !== null || child.signalCode !== null)
            throw Error('Owned model process exited');
          return (await fetch(url, { signal: AbortSignal.timeout(2000) }))
            .ok;
        },
        'owned model ready',
        120000,
      );
    return {
      ...env,
      ...this.addresses,
      QUALITY_MINERU_SNAPSHOT: path.join(output, 'mineru-snapshot.json'),
      QUALITY_BGE_SNAPSHOT: path.join(output, 'bge-snapshot.json'),
    };
  }
  async close() {
    for (const child of this.children) await stop(child);
  }
}
module.exports = { ModelServices, stop };
