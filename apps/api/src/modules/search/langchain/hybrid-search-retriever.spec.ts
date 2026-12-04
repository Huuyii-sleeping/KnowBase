import { describe, expect, it, vi } from 'vitest';
import { HybridSearchRetriever } from './hybrid-search-retriever';
import { fromSearchDocument } from './search-document';
import { AuthUser } from '../../auth/auth.types';
import { runWithAnswerDeadline } from '../../answer/answer-execution';
import { searchItemFixture as fixture } from './search-item.fixture';

const user = (id: string): AuthUser => ({
  id,
  username: id,
  displayName: id,
  role: 'MEMBER',
  team: id,
});
describe('request scoped LangChain hybrid Retriever', () => {
  it('uses the existing authorized search once without changing rank or evidence', async () => {
    const rows = [
      fixture(),
      { ...fixture(), chunkId: 'second', content: '第二块' },
    ];
    const search = {
        search: vi.fn().mockResolvedValue({ items: rows }),
      },
      principal = user('A');
    const retriever = new HybridSearchRetriever(search, 2, principal);
    principal.team = 'changed';
    const docs = await retriever.invoke('材料？', {
      configurable: { user: user('admin'), topK: 20 },
    });
    expect(search.search).toHaveBeenCalledExactlyOnceWith(
      { query: '材料？', topK: 2 },
      user('A'),
    );
    expect(docs.map(fromSearchDocument)).toEqual(rows);
  });
  it('isolates concurrent principals and preserves anonymous empty results', async () => {
    const search = {
      search: vi.fn(async (_query, principal) => ({
        items: principal ? [{ ...fixture(), title: principal.id }] : [],
      })),
    };
    const results = await Promise.all([
      new HybridSearchRetriever(search, 1, user('A')).invoke('a'),
      new HybridSearchRetriever(search, 5, user('B')).invoke('b'),
    ]);
    expect(results.map((docs) => docs[0].metadata.item.title)).toEqual([
      'A',
      'B',
    ]);
    expect(
      await new HybridSearchRetriever(search, 1).invoke('c'),
    ).toEqual([]);
    expect(search.search.mock.calls[2][1]).toBeUndefined();
  });
  it('propagates errors unchanged and never invents fallback Documents', async () => {
    const error = new Error('index unavailable');
    const search = { search: vi.fn().mockRejectedValue(error) };
    await expect(
      new HybridSearchRetriever(search, 5).invoke('q'),
    ).rejects.toBe(error);
    expect(search.search).toHaveBeenCalledTimes(1);
  });
  it('validates input before search and rejects pre-cancelled invocation', async () => {
    const search = { search: vi.fn() };
    for (const topK of [0, 21, NaN, 1.5])
      expect(() => new HybridSearchRetriever(search, topK)).toThrow();
    const retriever = new HybridSearchRetriever(search, 1);
    for (const query of [' ', 'a'.repeat(1001)])
      await expect(retriever.invoke(query)).rejects.toThrow();
    const signal = AbortSignal.abort(new Error('cancelled'));
    await expect(retriever.invoke('q', { signal })).rejects.toThrow(
      'cancelled',
    );
    expect(search.search).not.toHaveBeenCalled();
  });
  it('cancels a pending invocation, removes its listener and never returns late results', async () => {
    let resolve!: (value: any) => void;
    const search = {
      search: vi.fn(
        () =>
          new Promise<any>((r) => {
            resolve = r;
          }),
      ),
    };
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const pending = new HybridSearchRetriever(search, 1).invoke('q', {
      signal: controller.signal,
    });
    const rejected = expect(pending).rejects.toThrow('stop');
    await vi.waitFor(() =>
      expect(search.search).toHaveBeenCalledTimes(1),
    );
    controller.abort(new Error('stop'));
    await rejected;
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    resolve({ items: [fixture()] });
    expect(
      await new HybridSearchRetriever(
        { search: async () => ({ items: [] }) },
        1,
      ).invoke('next'),
    ).toEqual([]);
  });
  it('preserves the existing answer deadline error and prevents search after cancellation', async () => {
    const search = { search: vi.fn() },
      controller = new AbortController();
    controller.abort();
    await expect(
      runWithAnswerDeadline(
        () => new HybridSearchRetriever(search, 1).invoke('q'),
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'ANSWER_CANCELLED' });
    expect(search.search).not.toHaveBeenCalled();
  });
});
