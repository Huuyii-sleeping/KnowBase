import { hashText } from './shadow-contract';
const id = '11111111-1111-4111-8111-111111111111';
export const fixtureChunk = () => ({
  documentId: id,
  version: 1,
  contentId: id,
  generation: id,
  logicalChunkId: `${id}:v1:c0`,
  physicalId: `${id}:v1:c0:${id}`,
  chunkIndex: 0,
  content: '原文',
  contentHash: hashText('原文'),
  embedding: [1, 0],
  embeddingSpaceId: hashText('fixture'),
});
