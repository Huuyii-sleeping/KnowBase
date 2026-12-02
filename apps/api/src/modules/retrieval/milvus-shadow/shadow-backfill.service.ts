import {
  chunksDigest,
  collectionForRun,
  ShadowSnapshot,
} from './shadow-contract';
import type { AuthUser } from '../../auth/auth.types';
import type { ElasticsearchShadowExporter } from './elasticsearch-shadow-exporter';
import type { MilvusShadowStore } from './milvus-shadow.store';
import type { ShadowManifestStore, ShadowState } from './shadow-manifest.store';
import type { ShadowSourceStore } from './shadow-source.store';

export class ShadowBackfillService {
  constructor(
    private readonly sources: ShadowSourceStore,
    private readonly exporter: ElasticsearchShadowExporter,
    private readonly target: MilvusShadowStore,
    private readonly manifests: ShadowManifestStore,
  ) {}
  async backfill(
    runId: string,
    user: AuthUser,
    snapshot: ShadowSnapshot,
  ): Promise<'ready' | 'stale'> {
    if (this.target.collection !== collectionForRun(runId))
      throw new Error('Shadow run does not own collection');
    return this.manifests.exclusive(runId, snapshot.documentId, async () => {
      const put = (
        state: ShadowState,
        count = 0,
        digest: string | null = null,
      ) =>
        this.manifests.put(
          runId,
          this.target.collection,
          this.target.spaceId,
          snapshot,
          state,
          count,
          digest,
        );
      await put('writing');
      try {
        await this.target.removeDocument(snapshot.documentId);
        if (!(await this.sources.current(user, [snapshot])).length) {
          await this.target.remove(snapshot);
          await put('stale');
          return 'stale';
        }
        const chunks = await this.exporter.capture(snapshot);
        if (!(await this.sources.current(user, [snapshot])).length) {
          await this.target.remove(snapshot);
          await put('stale');
          return 'stale';
        }
        await this.target.upsert(chunks);
        const read = await this.target.read(snapshot);
        const digest = chunksDigest(chunks);
        if (read.length !== chunks.length || chunksDigest(read) !== digest)
          throw new Error('Shadow readback mismatch');
        if (!(await this.sources.current(user, [snapshot])).length) {
          await this.target.remove(snapshot);
          await put('stale');
          return 'stale';
        }
        await put('ready', chunks.length, digest);
        return 'ready';
      } catch (error) {
        try {
          await this.target.remove(snapshot);
          await put('failed');
        } catch {
          await put('cleanup_failed');
        }
        throw error;
      }
    });
  }
}
