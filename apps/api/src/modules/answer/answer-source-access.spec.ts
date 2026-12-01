import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnswerSourceAccessService } from './answer-source-access.service';
import { runWithAnswerDeadline } from './answer-execution';
import { source } from './answer.fixture';
import { AnswerFailure } from './answer-failure';

const items = [source('a', '正文', { documentVersion: 1 })];
const user = { id: 'reader', role: 'MEMBER' as const };
afterEach(() => vi.useRealTimers());

describe('in-flight answer source access', () => {
  it('aborts held generation after a committed source change and cleans up polling', async () => {
    vi.useFakeTimers();
    const store = { validate: vi.fn().mockResolvedValue(undefined) };
    const access = new AnswerSourceAccessService(store as any);
    let lease: Awaited<ReturnType<typeof access.watch>> | undefined;
    let signal: AbortSignal | undefined;
    const result = runWithAnswerDeadline(async (execution) => {
      lease = await access.watch(items, user, execution);
      signal = execution.signal;
      await new Promise(() => {});
    }).finally(() => lease?.close());
    const checked = expect(result).rejects.toMatchObject({
      code: 'ANSWER_SOURCE_CHANGED',
    });
    await vi.advanceTimersByTimeAsync(0);
    store.validate.mockRejectedValue(
      new AnswerFailure('ANSWER_SOURCE_CHANGED', 'changed'),
    );
    await vi.advanceTimersByTimeAsync(250);
    await checked;
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rechecks under publication locks even before the next poll, never sending stale results', async () => {
    const changed = new AnswerFailure('ANSWER_SOURCE_CHANGED', 'changed');
    const store = {
      validate: vi.fn().mockResolvedValue(undefined),
      publish: vi.fn().mockRejectedValue(changed),
    };
    const access = new AnswerSourceAccessService(store as any);
    const send = vi.fn();
    await expect(
      runWithAnswerDeadline(async (execution) => {
        const lease = await access.watch(items, user, execution);
        try {
          await lease.publish(send);
        } finally {
          lease.close();
        }
      }),
    ).rejects.toBe(changed);
    expect(send).not.toHaveBeenCalled();
  });

  it('requires a revision for every graph dependency, including non-first documents', async () => {
    const store = {
      validate: vi.fn().mockResolvedValue(undefined),
      publish: vi.fn(),
    };
    const access = new AnswerSourceAccessService(store as any);
    await runWithAnswerDeadline(async (execution) => {
      const lease = await access.watch(
        [
          source('a', '图谱', {
            sources: ['graph'],
            sourceRevisions: [
              { documentId: 'doc-a', version: 1 },
              { documentId: 'doc-b', version: 2 },
            ],
          }),
        ],
        user,
        execution,
      );
      lease.close();
    });
    expect(store.validate).toHaveBeenCalledWith(
      [
        { documentId: 'doc-a', version: 1 },
        { documentId: 'doc-b', version: 2 },
      ],
      user,
    );
    await expect(
      runWithAnswerDeadline((execution) =>
        access.watch(
          [source('bad', 'missing revision', { documentVersion: undefined })],
          user,
          execution,
        ),
      ),
    ).rejects.toMatchObject({ code: 'ANSWER_SOURCE_CHANGED' });
  });

  it('fails closed on database failure and does not expose its error text', async () => {
    const access = new AnswerSourceAccessService({
      validate: vi.fn().mockRejectedValue(new Error('private database URL')),
    } as any);
    await expect(
      runWithAnswerDeadline((execution) =>
        access.watch(items, user, execution),
      ),
    ).rejects.toMatchObject({
      code: 'ANSWER_ACCESS_UNAVAILABLE',
      message: 'Answer source access check failed',
    });
  });
  it('does not overlap polling and ignores a late poll failure after publication', async () => {
    vi.useFakeTimers();
    let rejectPoll!: (error: Error) => void;
    const store = {
      validate: vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockImplementation(
          () =>
            new Promise((_resolve, reject) => {
              rejectPoll = reject;
            }),
        ),
      publish: async (_r: unknown, _u: unknown, send: () => void) => send(),
    };
    const access = new AnswerSourceAccessService(store as any);
    await runWithAnswerDeadline(async (execution) => {
      const lease = await access.watch(items, user, execution);
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.validate).toHaveBeenCalledTimes(2);
      const send = vi.fn();
      await lease.publish(send);
      rejectPoll(new Error('late database failure'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(execution.signal.aborted).toBe(false);
      expect(send).toHaveBeenCalledOnce();
      expect(store.validate).toHaveBeenCalledTimes(2);
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans polling up on caller cancellation without leaking into another request', async () => {
    vi.useFakeTimers();
    const store = { validate: vi.fn().mockResolvedValue(undefined) };
    const access = new AnswerSourceAccessService(store as any);
    const caller = new AbortController();
    const pending = runWithAnswerDeadline(async (execution) => {
      await access.watch(items, user, execution);
      await new Promise(() => {});
    }, caller.signal);
    const checked = expect(pending).rejects.toMatchObject({
      code: 'ANSWER_CANCELLED',
    });
    await vi.advanceTimersByTimeAsync(0);
    caller.abort();
    await checked;
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.validate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    await runWithAnswerDeadline(async (execution) => {
      const lease = await access.watch(items, user, execution);
      expect(execution.signal.aborted).toBe(false);
      lease.close();
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
