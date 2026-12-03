import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MilvusClient } from '@zilliz/milvus2-sdk-node';
import { MilvusCollectionStore } from '../../retrieval/milvus/collection.store';
import { milvusSuccess } from '../../retrieval/milvus/collection-schema';
import type { VectorCollection } from '../../indexing/vector-route.store';
@Injectable()
export class MilvusCatalogAdapter implements OnModuleDestroy {
  private client?: MilvusClient;
  private readonly stores = new Map<string, Promise<MilvusCollectionStore>>();
  readonly alias: string;
  constructor(private readonly config: ConfigService) {
    this.alias = config.get('MILVUS_ALIAS', 'kb_rag_vectors');
    if (!/^kb_[a-z0-9_]{1,100}$/.test(this.alias))
      throw new Error('Invalid Milvus alias');
  }
  private connection(): MilvusClient {
    if (!this.client) {
      this.client = new MilvusClient({
        address: this.config.get('MILVUS_ADDRESS', '127.0.0.1:19530'),
        token: this.config.get('MILVUS_TOKEN'),
        timeout: 10000,
        maxRetries: 0,
        telemetry: { enabled: false },
      });
      void this.client.connectPromise.catch(() => undefined);
    }
    return this.client;
  }
  async collection(target: VectorCollection): Promise<MilvusCollectionStore> {
    const key = JSON.stringify([
      target.name,
      target.space_id,
      target.dimensions,
    ]);
    if (!this.stores.has(key)) {
      const pending = (async () => {
        const store = new MilvusCollectionStore(
          this.connection(),
          target.name,
          target.dimensions,
          target.space_id,
          'vector',
        );
        await store.initialize(target.state === 'building');
        return store;
      })();
      this.stores.set(key, pending);
      void pending.catch(() => this.stores.delete(key));
    }
    return this.stores.get(key)!;
  }
  async pointAlias(target: VectorCollection): Promise<void> {
    await this.collection(target);
    const client = this.connection();
    const aliases = await client.listAliases({ collection_name: target.name });
    milvusSuccess(aliases);
    if (aliases.aliases.includes(this.alias)) return;
    const collections = await client.showCollections();
    milvusSuccess(collections);
    let exists = false;
    for (const { name } of collections.data) {
      const list = await client.listAliases({ collection_name: name });
      milvusSuccess(list);
      if (list.aliases.includes(this.alias)) {
        exists = true;
        break;
      }
    }
    milvusSuccess(
      exists
        ? await client.alterAlias({
            collection_name: target.name,
            alias: this.alias,
          })
        : await client.createAlias({
            collection_name: target.name,
            alias: this.alias,
          }),
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.closeConnection();
    this.stores.clear();
  }
}
