const path = require('node:path');
const { readFile, readdir, writeFile } = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const {
  digest,
  localFile,
  validateCorpus,
  validateProtocol,
} = require('./validate.cjs');
const root = path.resolve(__dirname, '../../../../..');
const directory = path.join(root, 'benchmarks/ingestion-acceptance-v1');
async function fileInventory(repo = root, corpusDir = directory) {
  const files = [];
  async function walk(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (item.name === 'freeze.json') continue;
      const file = path.join(dir, item.name);
      if (item.isDirectory()) await walk(file);
      else {
        if (!item.isFile()) throw Error('Only regular corpus files allowed');
        files.push(path.relative(repo, file));
      }
    }
  }
  await walk(corpusDir);
  const protocol = JSON.parse(
    await readFile(path.join(corpusDir, 'protocol.json'), 'utf8'),
  );
  files.push(
    ...protocol.regressionSources,
    protocol.identities.bge.manifest,
    'pnpm-lock.yaml',
    '.env.example',
    'apps/api/src/modules/answer/answer-budget.ts',
  );
  for (const file of await readdir(__dirname))
    if (file.endsWith('.cjs'))
      files.push(path.relative(repo, path.join(__dirname, file)));
  return [...new Set(files)].sort();
}
async function buildFreeze() {
  const protocol = JSON.parse(await localFile(directory, 'protocol.json'));
  validateProtocol(protocol);
  const counts = await validateCorpus(directory);
  const tree = execFileSync(
    'git',
    ['rev-parse', '--verify', protocol.baselineCommit + '^{tree}'],
    { cwd: root, encoding: 'utf8' },
  ).trim();
  const files = {};
  for (const file of await fileInventory())
    files[file] = digest(await localFile(root, file));
  return {
    schema: 'acceptance-freeze-v1',
    date: protocol.frozenOn,
    baselineCommit: protocol.baselineCommit,
    baselineTree: tree,
    exposure:
      'authored and inspected; no model evaluation at freeze time; not blind',
    counts,
    files,
    inventorySha256: digest(JSON.stringify(files)),
  };
}
function compareFreeze(current, frozen) {
  require('node:assert/strict').deepEqual(
    current,
    frozen,
    'Frozen inputs/configuration/tools changed; do not overwrite an evaluated protocol',
  );
}
async function verifyFreeze() {
  const frozen = JSON.parse(
    await readFile(path.join(directory, 'freeze.json'), 'utf8'),
  );
  const current = await buildFreeze();
  compareFreeze(current, frozen);
  return {
    status: 'protocol-verified',
    ...current.counts,
    modelEvaluation: 'not-run',
    productionReadiness: 'not-verified',
  };
}
if (require.main === module) {
  (async () => {
    if (process.argv[2] === 'create') {
      await writeFile(
        path.join(directory, 'freeze.json'),
        JSON.stringify(await buildFreeze(), null, 2) + '\n',
        { flag: 'wx' },
      );
      console.log('Created pre-evaluation freeze; no model was called');
    } else if (process.argv[2] === 'verify')
      console.log(JSON.stringify(await verifyFreeze(), null, 2));
    else throw Error('Usage: node freeze.cjs create|verify');
  })().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { buildFreeze, verifyFreeze, compareFreeze };
