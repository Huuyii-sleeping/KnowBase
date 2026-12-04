import { describe, expect, it } from 'vitest';
import {
  Annotation,
  StateGraph,
  START,
  END,
} from '@langchain/langgraph';
import { HybridSearchRetriever } from './hybrid-search-retriever';
import { fromSearchDocument } from './search-document';
import { searchItemFixture } from './search-item.fixture';

describe('pinned LangGraph and LangChain compatibility (no production Agent)', () => {
  it('runs a bounded graph with the same typed Retriever and preserves source identities', async () => {
    const state = Annotation.Root({
      query: Annotation<string>(),
      items: Annotation<ReturnType<typeof searchItemFixture>[]>(),
    });
    const item = searchItemFixture();
    const retriever = new HybridSearchRetriever(
      { search: async () => ({ items: [item] }) },
      1,
    );
    const graph = new StateGraph(state)
      .addNode('retrieve', async (s) => ({
        items: (await retriever.invoke(s.query)).map(
          fromSearchDocument,
        ),
      }))
      .addEdge(START, 'retrieve')
      .addEdge('retrieve', END)
      .compile();
    expect(
      (await graph.invoke({ query: '材料？' }, { recursionLimit: 3 }))
        .items,
    ).toEqual([item]);
  });
  it('propagates failures and pre-cancellation instead of hiding them in state', async () => {
    const state = Annotation.Root({ query: Annotation<string>() });
    let calls = 0;
    const graph = new StateGraph(state)
      .addNode('failure', () => {
        calls++;
        throw new Error('failure');
      })
      .addEdge(START, 'failure')
      .addEdge('failure', END)
      .compile();
    await expect(
      graph.invoke(
        { query: 'x' },
        { signal: AbortSignal.abort(new Error('cancelled')) },
      ),
    ).rejects.toThrow();
    expect(calls).toBe(0);
    await expect(graph.invoke({ query: 'x' })).rejects.toThrow(
      'failure',
    );
    expect(calls).toBe(1);
  });
});
