import { createHash } from 'node:crypto';

export interface ShadowSnapshot {
  documentId: string;
  version: number;
  contentId: string;
  generation: string;
}
export interface ShadowChunk extends ShadowSnapshot {
  physicalId: string;
  logicalChunkId: string;
  chunkIndex: number;
  content: string;
  contentHash: string;
  embedding: number[];
  embeddingSpaceId: string;
}
export interface ShadowHit extends Omit<ShadowChunk, 'embedding'> {
  rawScore: number;
  score: number;
}
export const hashText = (text: string) =>
  createHash('sha256').update(text).digest('hex');
export const shadowKey = (
  chunk: Pick<
    ShadowChunk,
    'documentId' | 'version' | 'contentId' | 'generation' | 'physicalId'
  >,
) =>
  hashText(
    JSON.stringify([
      chunk.documentId,
      chunk.version,
      chunk.contentId,
      chunk.generation,
      chunk.physicalId,
    ]),
  );
export const snapshotKey = (snapshot: ShadowSnapshot) =>
  JSON.stringify([
    snapshot.documentId,
    snapshot.version,
    snapshot.contentId,
    snapshot.generation,
  ]);
export function assertVector(vector: number[], dimensions: number): void {
  if (
    !Array.isArray(vector) ||
    vector.length !== dimensions ||
    !vector.every(
      (value) => Number.isFinite(value) && Number.isFinite(Math.fround(value)),
    ) ||
    !vector.some((value) => Math.fround(value) !== 0)
  )
    throw new Error('Invalid shadow vector');
}
export const isUuid = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
export function collectionForRun(runId: string): string {
  if (!isUuid(runId)) throw new Error('Invalid shadow run ID');
  return `kb_shadow_${runId.replaceAll('-', '')}`;
}
export function assertSnapshot(value: ShadowSnapshot): void {
  if (
    ![value.documentId, value.contentId, value.generation].every(isUuid) ||
    !Number.isSafeInteger(value.version) ||
    value.version < 1 ||
    value.version > 2147483647
  )
    throw new Error('Invalid shadow snapshot');
}
export function assertChunk(
  chunk: ShadowChunk,
  dimensions: number,
  spaceId: string,
): void {
  assertChunkMetadata(chunk, spaceId);
  assertVector(chunk.embedding, dimensions);
}
export function assertChunkMetadata(
  chunk: Omit<ShadowChunk, 'embedding'>,
  spaceId: string,
): void {
  assertSnapshot(chunk);
  if (
    chunk.embeddingSpaceId !== spaceId ||
    !/^[a-f0-9]{64}$/.test(spaceId) ||
    !Number.isSafeInteger(chunk.chunkIndex) ||
    chunk.chunkIndex < 0 ||
    chunk.chunkIndex > 2147483647 ||
    chunk.logicalChunkId !==
      `${chunk.documentId}:v${chunk.version}:c${chunk.chunkIndex}` ||
    chunk.physicalId !== `${chunk.logicalChunkId}:${chunk.generation}` ||
    typeof chunk.content !== 'string' ||
    !chunk.content.trim() ||
    Buffer.byteLength(chunk.content) > 60000 ||
    hashText(chunk.content) !== chunk.contentHash
  )
    throw new Error('Invalid shadow chunk identity, content or space');
}
export function compatibleCosine(raw: number): number {
  if (!Number.isFinite(raw) || raw < -1.00001 || raw > 1.00001)
    throw new Error('Invalid Milvus cosine score');
  return (1 + Math.max(-1, Math.min(1, raw))) / 2;
}
export function chunksDigest(chunks: ShadowChunk[]): string {
  return hashText(
    JSON.stringify(
      [...chunks]
        .sort((a, b) => a.physicalId.localeCompare(b.physicalId))
        .map((chunk) => [
          shadowKey(chunk),
          chunk.contentHash,
          chunk.embedding.map(Math.fround),
        ]),
    ),
  );
}
