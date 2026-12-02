const { performance } = require('node:perf_hooks');
const { shadow } = require('./shadow-runtime.cjs');
async function compareQuery(runtime, vector, topK) {
  const { snapshotKey, assertVector } = shadow('shadow-contract');
  const { config, sources, manifests, user, target, exporter, es } = runtime;
  assertVector(vector, config.dimensions);
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > 100)
    throw new Error('Invalid comparison TopK');
  const snapshots = await sources.current(
    user,
    await manifests.ready(config.runId, config.collection, config.spaceId),
  );
  const filter = {
    bool: {
      filter: [
        {
          bool: {
            minimum_should_match: 1,
            should: snapshots.map((s) => ({
              bool: {
                filter: [
                  { term: { document_id: s.documentId } },
                  { term: { document_version: s.version } },
                  { term: { generation_id: s.generation } },
                ],
              },
            })),
          },
        },
      ],
    },
  };
  const esStart = performance.now();
  const result = snapshots.length
    ? await es.search({
        index: config.esIndex,
        size: topK,
        knn: {
          field: 'embedding',
          query_vector: vector,
          k: topK,
          num_candidates: Math.max(100, topK),
          filter,
        },
        _source: [
          'document_id',
          'document_version',
          'generation_id',
          'chunk_index',
          'content',
          'ingestion',
        ],
      })
    : { hits: { hits: [] } };
  const esMs = performance.now() - esStart;
  const mvStart = performance.now();
  const rawMilvus = await target.search(vector, topK, snapshots);
  const milvusMs = performance.now() - mvStart;
  const milvus = await exporter.hydrate(rawMilvus);
  const current = await sources.current(user, snapshots);
  if (
    current.length !== snapshots.length ||
    current.some((s, i) => snapshotKey(s) !== snapshotKey(snapshots[i]))
  )
    throw new Error(
      'Comparison scope changed; repeat on a fresh stable snapshot',
    );
  const scope = new Map(snapshots.map((s) => [s.documentId, s]));
  const elasticsearch = result.hits.hits.map((hit) => {
    const row = hit._source,
      s = scope.get(row.document_id);
    if (
      !s ||
      row.document_version !== s.version ||
      row.generation_id !== s.generation ||
      row.ingestion?.embeddingFingerprint !== config.spaceId
    )
      throw new Error('Out-of-scope ES comparison hit');
    return {
      ...s,
      physicalId: hit._id,
      chunkIndex: row.chunk_index,
      score: hit._score,
      content: row.content,
    };
  });
  const esIds = new Set(elasticsearch.map((h) => h.physicalId)),
    mvIds = new Set(milvus.map((h) => h.physicalId));
  return {
    latencyScope:
      'backend-vector-search-only; shared authorization and source hydration excluded',
    elasticsearch,
    milvus,
    esMs,
    milvusMs,
    shared: [...esIds].filter((id) => mvIds.has(id)),
    lost: [...esIds].filter((id) => !mvIds.has(id)),
    added: [...mvIds].filter((id) => !esIds.has(id)),
  };
}
module.exports = { compareQuery };
