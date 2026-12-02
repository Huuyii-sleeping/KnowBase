import type { ElasticsearchShadowExporter } from './elasticsearch-shadow-exporter';
import type { AuthUser } from '../../auth/auth.types';
import type { ShadowManifestStore } from './shadow-manifest.store';
import type { ShadowSourceStore } from './shadow-source.store';
import type { MilvusShadowStore } from './milvus-shadow.store';
import { collectionForRun, snapshotKey, ShadowHit } from './shadow-contract';

/** Explicit experiment use case only. No provider switch in production search. */
export class ShadowQueryService {
  constructor(
    private readonly sources: ShadowSourceStore,
    private readonly target: MilvusShadowStore,
    private readonly manifests: ShadowManifestStore,
    private readonly exporter: ElasticsearchShadowExporter,
  ) {}
  async search(
    runId: string,
    user: AuthUser,
    vector: number[],
    topK: number,
  ): Promise<ShadowHit[]> {
    if (this.target.collection !== collectionForRun(runId))
      throw new Error('Shadow run does not own collection');
    const ready = await this.manifests.ready(
      runId,
      this.target.collection,
      this.target.spaceId,
    );
    const snapshots = await this.sources.current(user, ready);
    const hits = await this.target.search(vector, topK, snapshots);
    const hydrated = await this.exporter.hydrate(hits);
    const current = new Set(
      (await this.sources.current(user, snapshots)).map(snapshotKey),
    );
    return hydrated.filter((hit) => current.has(snapshotKey(hit)));
  }
}
