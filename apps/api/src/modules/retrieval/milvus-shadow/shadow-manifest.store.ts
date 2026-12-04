import type { DataSource } from 'typeorm';
import {
  assertSnapshot,
  collectionForRun,
  ShadowSnapshot,
} from './shadow-contract';
export type ShadowState =
  'writing' | 'ready' | 'stale' | 'failed' | 'cleanup_failed';
/** Optional shadow schema is installed explicitly for the shadow runner only. */
export class ShadowManifestStore {
  constructor(private readonly source: DataSource) {}
  async exclusive<T>(
    runId: string,
    documentId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const runner = this.source.createQueryRunner();
    let locked = false;
    try {
      await runner.connect();
      const rows = await runner.query(
        'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
        [`shadow:${runId}:${documentId}`],
      );
      locked = rows[0].locked;
      if (!locked) throw new Error('Shadow document already running');
      return await work();
    } finally {
      try {
        if (locked)
          await runner.query(
            'SELECT pg_advisory_unlock(hashtextextended($1,0))',
            [`shadow:${runId}:${documentId}`],
          );
      } finally {
        await runner.release();
      }
    }
  }
  async put(
    runId: string,
    collection: string,
    spaceId: string,
    snapshot: ShadowSnapshot,
    state: ShadowState,
    count = 0,
    digest: string | null = null,
  ): Promise<void> {
    assertSnapshot(snapshot);
    if (
      collection !== collectionForRun(runId) ||
      !/^[a-f0-9]{64}$/.test(spaceId)
    )
      throw new Error('Shadow manifest ownership mismatch');
    await this.source
      .query(
        `INSERT INTO kh_vector_shadow
      (run_id,document_id,collection_name,space_id,version,content_id,generation,state,chunk_count,digest)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT(run_id,document_id) DO UPDATE SET version=EXCLUDED.version,
      content_id=EXCLUDED.content_id,generation=EXCLUDED.generation,state=EXCLUDED.state,
      chunk_count=EXCLUDED.chunk_count,digest=EXCLUDED.digest,updated_at=clock_timestamp()
      WHERE kh_vector_shadow.collection_name=EXCLUDED.collection_name AND kh_vector_shadow.space_id=EXCLUDED.space_id
      RETURNING document_id`,
        [
          runId,
          snapshot.documentId,
          collection,
          spaceId,
          snapshot.version,
          snapshot.contentId,
          snapshot.generation,
          state,
          count,
          digest,
        ],
      )
      .then((rows) => {
        if (rows.length !== 1)
          throw new Error('Shadow manifest configuration changed');
      });
  }
  async ready(
    runId: string,
    collection: string,
    spaceId: string,
  ): Promise<ShadowSnapshot[]> {
    if (collection !== collectionForRun(runId))
      throw new Error('Shadow manifest ownership mismatch');
    return this.source.query(
      `SELECT document_id AS "documentId",version,content_id AS "contentId",generation
      FROM kh_vector_shadow WHERE run_id=$1 AND collection_name=$2 AND space_id=$3 AND state='ready'
      ORDER BY document_id`,
      [runId, collection, spaceId],
    );
  }
}
