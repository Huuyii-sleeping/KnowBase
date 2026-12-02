const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');

const bucket = 'acceptance';
const databases = [
  {
    service: 'postgres',
    file: 'postgres.dump',
    dump: [
      'pg_dump',
      '-U',
      'delivery_test',
      '-d',
      'delivery_test',
      '-Fc',
      '-f',
    ],
    restore: [
      'pg_restore',
      '-U',
      'delivery_test',
      '-d',
      'delivery_test',
      '--clean',
      '--if-exists',
      '--exit-on-error',
      '--single-transaction',
    ],
  },
  {
    service: 'mongo',
    file: 'mongo.archive',
    dump: ['mongodump', '--db=acceptance', '--gzip'],
    restore: [
      'mongorestore',
      '--nsInclude=acceptance.*',
      '--gzip',
      '--drop',
      '--stopOnError',
    ],
  },
];

function sha(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function objectSnapshot(env, save = async () => {}) {
  const objects = [];
  if (!(await env.objects.bucketExists(bucket))) return objects;
  for await (const { name: key } of env.objects.listObjectsV2(
    bucket,
    '',
    true,
  )) {
    const { metaData, size } = await env.objects.statObject(bucket, key);
    const chunks = [];
    for await (const chunk of await env.objects.getObject(bucket, key))
      chunks.push(chunk);
    const body = Buffer.concat(chunks);
    assert.equal(body.length, size);
    const entry = { key, bytes: size, sha256: sha(body), metadata: metaData };
    await save(entry, body);
    objects.push(entry);
  }
  return objects.sort((a, b) => a.key.localeCompare(b.key));
}

async function backup(env, directory, checkpoint) {
  const archives = [];
  for (const { service, file, dump } of databases) {
    const remote = '/tmp/' + file;
    await env.compose(
      'exec',
      '-T',
      service,
      ...dump,
      ...(service === 'mongo' ? ['--archive=' + remote] : [remote]),
    );
    await env.compose('cp', service + ':' + remote, path.join(directory, file));
    archives.push({
      file,
      sha256: sha(await readFile(path.join(directory, file))),
    });
  }
  const objects = await objectSnapshot(env, (entry, body) =>
    writeFile(path.join(directory, entry.sha256 + '.object'), body),
  );
  const manifest = { schema: 1, ...checkpoint, archives, objects };
  await writeFile(
    path.join(directory, 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  );
  return manifest;
}

async function verify(directory, modelSpace) {
  const manifest = JSON.parse(
    await readFile(path.join(directory, 'manifest.json'), 'utf8'),
  );
  assert.equal(manifest.schema, 1);
  assert.deepEqual(manifest.modelSpace, modelSpace, 'Model space mismatch');
  assert.deepEqual(
    manifest.archives.map(({ file }) => file),
    databases.map(({ file }) => file),
  );
  for (const entry of [...manifest.archives, ...manifest.objects]) {
    assert.match(entry.sha256, /^[a-f0-9]{64}$/);
    const file = entry.file ?? entry.sha256 + '.object';
    const bytes = await readFile(path.join(directory, file));
    assert.equal(sha(bytes), entry.sha256, 'Backup checksum mismatch: ' + file);
    if ('bytes' in entry) assert.equal(bytes.length, entry.bytes);
  }
  return manifest;
}

async function restore(env, directory, manifest) {
  for (const { service, file, restore: command } of databases) {
    const remote = '/tmp/' + file;
    await env.compose('cp', path.join(directory, file), service + ':' + remote);
    await env.compose(
      'exec',
      '-T',
      service,
      ...command,
      ...(service === 'mongo' ? ['--archive=' + remote] : [remote]),
    );
  }
  assert.equal(await env.objects.bucketExists(bucket), false);
  await env.objects.makeBucket(bucket);
  for (const entry of manifest.objects) {
    const bytes = await readFile(
      path.join(directory, entry.sha256 + '.object'),
    );
    await env.objects.putObject(
      bucket,
      entry.key,
      bytes,
      bytes.length,
      entry.metadata,
    );
  }
}

module.exports = { backup, verify, restore, objectSnapshot, sha };
