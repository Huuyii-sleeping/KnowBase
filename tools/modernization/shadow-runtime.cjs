const path = require('node:path');
const { createRequire } = require('node:module');
const apiRequire = createRequire(
  path.resolve(__dirname, '../../apps/api/package.json'),
);
apiRequire('reflect-metadata');
const { DataSource } = apiRequire('typeorm');
const { Client } = apiRequire('@elastic/elasticsearch');
const load = (file) =>
  require(path.resolve(__dirname, '../../apps/api/dist/src/modules', file));
const shadow = (file) => load(`retrieval/milvus-shadow/${file}.js`);
function validateConfig(config) {
  const { collectionForRun, isUuid } = shadow('shadow-contract');
  const collection = collectionForRun(config.runId);
  if (
    !Number.isSafeInteger(config.dimensions) ||
    config.dimensions < 2 ||
    config.dimensions > 32768 ||
    !/^[a-f0-9]{64}$/.test(config.spaceId) ||
    !isUuid(config.userId) ||
    !Array.isArray(config.documentIds) ||
    !config.documentIds.length ||
    config.documentIds.length > 1000 ||
    !config.documentIds.every(isUuid) ||
    new Set(config.documentIds).size !== config.documentIds.length ||
    typeof config.esIndex !== 'string' ||
    !/^[a-z0-9_-]+$/.test(config.esIndex) ||
    !config.postgresUrl ||
    !config.esNode ||
    !config.milvusAddress
  )
    throw new Error('Invalid explicit shadow configuration');
  const queries = config.queries ?? [];
  if (!Array.isArray(queries) || queries.length > 100)
    throw new Error('Invalid shadow query budget');
  for (const query of queries) {
    if (
      query.spaceId !== config.spaceId ||
      typeof query.id !== 'string' ||
      !Number.isSafeInteger(query.topK) ||
      query.topK < 1 ||
      query.topK > 100
    )
      throw new Error('Invalid shadow query configuration');
    shadow('shadow-contract').assertVector(query.vector, config.dimensions);
  }
  return { ...config, collection };
}
async function openShadow(input) {
  const config = validateConfig(input);
  const { Document } = load('documents/entities/document.entity.js');
  const { User } = load('users/entities/user.entity.js');
  const { DocumentAccessService } = load(
    'authorization/document-access.service.js',
  );
  const source = new DataSource({
    type: 'postgres',
    url: config.postgresUrl,
    entities: [Document, User],
    extra: { connectionTimeoutMillis: 10000, statement_timeout: 15000 },
  });
  const es = new Client({
    node: config.esNode,
    maxRetries: 0,
    requestTimeout: 15000,
  });
  const { MilvusShadowStore } = shadow('milvus-shadow.store');
  const target = MilvusShadowStore.connect(
    config.milvusAddress,
    config.collection,
    config.dimensions,
    config.spaceId,
    config.milvusToken,
  );
  try {
    await source.initialize();
    const { ShadowSourceStore } = shadow('shadow-source.store');
    const { ShadowManifestStore } = shadow('shadow-manifest.store');
    const { ElasticsearchShadowExporter } = shadow(
      'elasticsearch-shadow-exporter',
    );
    const { ShadowBackfillService } = shadow('shadow-backfill.service');
    const { ShadowQueryService } = shadow('shadow-query.service');
    const sources = new ShadowSourceStore(
      source,
      new DocumentAccessService(source.getRepository(Document)),
    );
    const manifests = new ShadowManifestStore(source);
    const exporter = new ElasticsearchShadowExporter(
      es,
      config.esIndex,
      config.dimensions,
      config.spaceId,
    );
    return {
      config,
      source,
      es,
      target,
      sources,
      manifests,
      exporter,
      user: { id: config.userId },
      backfill: new ShadowBackfillService(sources, exporter, target, manifests),
      query: new ShadowQueryService(sources, target, manifests, exporter),
      async close() {
        await Promise.allSettled([
          target.close(),
          es.close(),
          source.destroy(),
        ]);
      },
    };
  } catch (error) {
    await Promise.allSettled([
      target.close(),
      es.close(),
      source.isInitialized ? source.destroy() : Promise.resolve(),
    ]);
    throw error;
  }
}
module.exports = { openShadow, validateConfig, shadow, load, apiRequire };
