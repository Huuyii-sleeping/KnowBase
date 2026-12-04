import { HybridSearchItem } from '../hybrid-search.service';

export const searchItemFixture = (): HybridSearchItem => ({
  documentId: 'doc-1',
  documentVersion: 3,
  chunkId: 'doc-1:g:c2',
  chunkIndex: 2,
  sourceReference: {
    version: 3,
    contentId: 'body-3',
    generation: 'generation-3',
    chunkIndex: 2,
  },
  sourceRevisions: [
    { documentId: 'doc-1', version: 3 },
    { documentId: 'doc-2', version: 5 },
  ],
  title: '证据表格',
  content: '原文\n| 日期 | 金额 |\n| 12月 | 32元 |',
  category: null,
  team: 'team-A',
  tags: ['tag'],
  sources: ['semantic', 'keyword'],
  score: 0.9,
  keywordScore: 3.4,
  semanticScore: 0.8,
  rerankScore: 0.7,
});
