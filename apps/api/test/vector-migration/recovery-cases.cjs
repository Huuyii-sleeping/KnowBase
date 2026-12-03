const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { runtime } = require('./environment.cjs');
const { chunksDigest } =
  require('../../../../tools/modernization/shadow-runtime.cjs').shadow(
    'shadow-contract',
  );
async function recoveryCases(env, r, endpoints, space, admin) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'knowbase-m2-recovery-'),
  );
  let restored;
  try {
    const snapshots = await r.routes.snapshots(),
      route = await r.routes.current();
    await r.migration.verify(route, snapshots);
    const client = r.es.client;
    const mapping = (
      await client.indices.getMapping({ index: 'migration_chunks' })
    ).migration_chunks.mappings;
    const sources = await client.search({
      index: 'migration_chunks',
      size: 10000,
      track_total_hits: true,
      query: { match_all: {} },
    });
    assert.equal(sources.hits.total.value, sources.hits.hits.length);
    const manifest = {
      schema: 'vector-recovery-v1',
      spaceId: space,
      route,
      snapshots,
      esRows: sources.hits.hits.map((h) => ({ id: h._id, source: h._source })),
    };
    const serialized = JSON.stringify(manifest),
      digest = createHash('sha256').update(serialized).digest('hex');
    await fs.writeFile(path.join(directory, 'manifest.json'), serialized, {
      mode: 0o600,
    });
    const dump = await env.compose(
      'exec',
      '-T',
      'postgres',
      'pg_dump',
      '-U',
      'shadow_test',
      '-d',
      'shadow_test',
      '--no-owner',
      '--no-privileges',
    );
    await fs.writeFile(path.join(directory, 'postgres.sql'), dump, {
      mode: 0o600,
    });
    await env.compose(
      'exec',
      '-T',
      'postgres',
      'createdb',
      '-U',
      'shadow_test',
      'shadow_restored',
    );
    await env.compose(
      'cp',
      path.join(directory, 'postgres.sql'),
      'postgres:/tmp/m2-postgres.sql',
    );
    await env.compose(
      'exec',
      '-T',
      'postgres',
      'psql',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'shadow_test',
      '-d',
      'shadow_restored',
      '-f',
      '/tmp/m2-postgres.sql',
    );
    assert.equal(
      createHash('sha256')
        .update(await fs.readFile(path.join(directory, 'manifest.json')))
        .digest('hex'),
      digest,
    );
    const restoreUrl = new URL(endpoints.postgresUrl);
    restoreUrl.pathname = '/shadow_restored';
    restored = await runtime(
      { ...endpoints, postgresUrl: restoreUrl.toString() },
      space,
    );
    assert.deepEqual(await restored.routes.snapshots(), snapshots);
    const originalDocs = await r.source.query(
      'SELECT id,version,content_id,permissions,status FROM kh_document ORDER BY id',
    );
    assert.deepEqual(
      await restored.source.query(
        'SELECT id,version,content_id,permissions,status FROM kh_document ORDER BY id',
      ),
      originalDocs,
    );
    // Simulate loss of the entire ES vector index, not just a single block.
    await client.indices.delete({ index: 'migration_chunks' });
    await assert.rejects(
      restored.switches.switch(admin, route.name, 'elasticsearch'),
    );
    await client.indices.create({
      index: 'migration_chunks',
      mappings: mapping,
    });
    const write = await client.bulk({
      refresh: true,
      operations: manifest.esRows.flatMap((row) => [
        { index: { _index: 'migration_chunks', _id: row.id } },
        row.source,
      ]),
    });
    assert.equal(write.errors, false);
    await restored.migration.verify(route, snapshots, false);
    await restored.switches.switch(admin, route.name, 'elasticsearch');
    // Remove Milvus completely and rebuild it solely from the verified ES backup.
    const dropped = await r.catalog
      .connection()
      .dropAlias({ alias: r.catalog.alias });
    require('../../../../tools/modernization/shadow-runtime.cjs')
      .shadow('milvus-shadow.schema')
      .milvusSuccess(dropped);
    await (await r.catalog.collection(route)).drop();
    const next = await restored.switches.prepare(admin);
    for (const snapshot of snapshots)
      assert.ok(
        await restored.migration.backfill(snapshot.documentId, next.name),
      );
    await restored.switches.switch(admin, next.name, 'milvus');
    for (const snapshot of snapshots) {
      const es = await restored.es.exportChunks(snapshot, true, space),
        mv = await (await restored.catalog.collection(next)).read(snapshot);
      assert.equal(chunksDigest(mv), chunksDigest(es));
    }
    assert.deepEqual(
      await restored.source.query(
        'SELECT id,version,content_id,permissions,status FROM kh_document ORDER BY id',
      ),
      originalDocs,
    );
    return {
      documents: snapshots.length,
      esRows: manifest.esRows.length,
      postgresRestored: true,
      permissionsPreserved: true,
      milvusRebuiltWithoutModels: true,
      manifestSha256: digest,
    };
  } finally {
    await restored?.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
}
module.exports = { recoveryCases };
