import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWithModelDiagnostics } from './model-fetch';
import { invokeAnswerModel } from './chat-model-invocation';
import {
  AnswerTelemetry,
  withAnswerTelemetry,
} from '../observability/answer-telemetry';
import { TelemetryEvent } from '../observability/answer-telemetry.types';
import { captureModelFailure } from '../observability/model-call-telemetry';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function session() {
  const events: TelemetryEvent[] = [];
  return {
    events,
    telemetry: new AnswerTelemetry((e) => events.push(structuredClone(e))),
  };
}

describe('diagnostic-only model fetch', () => {
  it('separates headers wait from body and SDK completion without changing the response', async () => {
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const response = new Response('answer');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        now += 20;
        return response;
      }),
    );
    const current = session();
    expect(
      await withAnswerTelemetry(current.telemetry, () =>
        invokeAnswerModel(async () => {
          const received = await fetchWithModelDiagnostics(
            'https://private.test',
          );
          expect(received).toBe(response);
          expect(received.bodyUsed).toBe(false);
          now += 30;
          return { content: await received.text() };
        }),
      ),
    ).toBe('answer');
    expect(
      current.events.find((e) => e.event === 'rag.answer.model'),
    ).toMatchObject({
      latencyMs: 50,
      transport: {
        fetchCount: 1,
        responseCount: 1,
        firstResponseHeadersMs: 20,
        lastResponseHeadersMs: 20,
        afterResponseHeadersMs: 30,
      },
    });
    expect(JSON.stringify(current.events)).not.toMatch(
      /private|"started":|"ended":/,
    );
  });

  it('distinguishes failure before headers from failure while consuming a response body', async () => {
    const before = session(),
      after = session();
    const timeout = Object.assign(new Error('private connection'), {
      name: 'TimeoutError',
    });
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error('private body failure'));
        },
      }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValueOnce(timeout).mockResolvedValueOnce(response),
    );
    await expect(
      withAnswerTelemetry(before.telemetry, () =>
        invokeAnswerModel(async () => {
          await fetchWithModelDiagnostics('https://private.test');
          return { content: 'unused' };
        }),
      ),
    ).rejects.toMatchObject({ code: 'MODEL_TIMEOUT' });
    await expect(
      withAnswerTelemetry(after.telemetry, () =>
        invokeAnswerModel(async () => {
          const received = await fetchWithModelDiagnostics(
            'https://private.test',
          );
          return { content: await received.text() };
        }),
      ),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    const first = before.events.find((e) => e.event === 'rag.answer.model');
    const second = after.events.find((e) => e.event === 'rag.answer.model');
    expect(first).toMatchObject({
      transport: { fetchCount: 1, responseCount: 0 },
    });
    if (
      first?.event !== 'rag.answer.model' ||
      second?.event !== 'rag.answer.model'
    )
      throw Error('Missing model event');
    expect(first.transport).not.toHaveProperty('firstResponseHeadersMs');
    expect(first.transport).not.toHaveProperty('afterResponseHeadersMs');
    expect(second.transport).toMatchObject({ fetchCount: 1, responseCount: 1 });
    expect(second.transport?.firstResponseHeadersMs).toBeGreaterThanOrEqual(0);
    expect(second.transport?.afterResponseHeadersMs).toBeGreaterThanOrEqual(0);
  });

  it('counts multiple fetches in one call without sharing timing with a parallel call', async () => {
    const left = session(),
      right = session();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok')),
    );
    await Promise.all(
      [
        [left, 2],
        [right, 1],
      ].map(async ([raw, count]) => {
        const current = raw as typeof left;
        await withAnswerTelemetry(current.telemetry, () =>
          invokeAnswerModel(async () => {
            for (let i = 0; i < Number(count); i++) {
              await fetchWithModelDiagnostics('https://private.test');
              await Promise.resolve();
            }
            return { content: 'ok' };
          }),
        );
        expect(
          current.events.find((e) => e.event === 'rag.answer.model'),
        ).toMatchObject({
          transport: { fetchCount: count, responseCount: count },
        });
      }),
    );
  });

  it('freezes an interrupted call even when fetch returns headers after the model deadline', async () => {
    vi.useFakeTimers();
    let resolve!: (value: Response) => void;
    const response = new Response('late');
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((r) => {
            resolve = r;
          }),
      ),
    );
    const events: TelemetryEvent[] = [];
    const telemetry = new AnswerTelemetry((e) => events.push(e));
    const pending = withAnswerTelemetry(telemetry, () =>
      invokeAnswerModel(async () => {
        const result = await fetchWithModelDiagnostics('https://private.test');
        return { content: await result.text() };
      }),
    );
    const checked = expect(pending).rejects.toMatchObject({
      code: 'MODEL_TIMEOUT',
    });
    await vi.advanceTimersByTimeAsync(30000);
    await checked;
    const snapshot = JSON.stringify(events);
    resolve(response);
    await vi.advanceTimersByTimeAsync(1);
    expect(JSON.stringify(events)).toBe(snapshot);
    expect(events.find((e) => e.event === 'rag.answer.model')).toMatchObject({
      transport: { responseCount: 0 },
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves arguments, signal, response identity and cancellation behavior', async () => {
    const response = new Response('body');
    const fetch = vi.fn().mockResolvedValueOnce(response);
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const init = {
      method: 'POST',
      body: 'private body',
      signal: controller.signal,
    };
    expect(await fetchWithModelDiagnostics('https://example.test', init)).toBe(
      response,
    );
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://example.test', init);
    const error = new DOMException('private reason', 'AbortError');
    fetch.mockRejectedValueOnce(error);
    controller.abort(error);
    await expect(
      fetchWithModelDiagnostics('https://example.test', init),
    ).rejects.toBe(error);
  });

  it('isolates concurrent failures and a later successful call without altering errors', async () => {
    const a = session(),
      b = session();
    const reset = Object.assign(new Error('secret'), { code: 'ECONNRESET' });
    const timeout = new TypeError('private target', {
      cause: Object.assign(new Error(), {
        name: 'ConnectTimeoutError',
        code: 'UND_ERR_CONNECT_TIMEOUT',
      }),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: string) => {
        await Promise.resolve();
        throw input.endsWith('/a') ? timeout : reset;
      }),
    );
    await Promise.all(
      [
        [a, 'a', 'UND_ERR_CONNECT_TIMEOUT'],
        [b, 'b', 'ECONNRESET'],
      ].map(async ([raw, id, code]) => {
        const current = raw as typeof a;
        await withAnswerTelemetry(current.telemetry, async () => {
          await expect(
            invokeAnswerModel(async () => {
              await fetchWithModelDiagnostics(`https://example.test/${id}`);
              return { content: 'unused' };
            }),
          ).rejects.toHaveProperty('code');
          expect(await invokeAnswerModel(async () => ({ content: 'ok' }))).toBe(
            'ok',
          );
          current.telemetry.finish({ status: 'success' });
        });
        const calls = current.events.filter(
          (e) => e.event === 'rag.answer.model',
        );
        expect(calls[0]).toMatchObject({
          failure: { phase: 'fetch', codes: [code] },
        });
        expect(calls.at(-1)).not.toHaveProperty('failure');
        expect(JSON.stringify(current.events)).not.toMatch(
          /secret|private target|example.test/,
        );
      }),
    );
  });

  it('distinguishes the local model budget and ignores late fetch failures', async () => {
    vi.useFakeTimers();
    const current = session();
    let reject!: (error: Error) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((_, r) => {
            reject = r;
          }),
      ),
    );
    const pending = withAnswerTelemetry(current.telemetry, () =>
      invokeAnswerModel(async () => {
        await fetchWithModelDiagnostics('https://example.test');
        return { content: 'late' };
      }),
    );
    const checked = expect(pending).rejects.toMatchObject({
      code: 'MODEL_TIMEOUT',
    });
    await vi.advanceTimersByTimeAsync(30000);
    await checked;
    current.telemetry.finish({ status: 'error', errorCode: 'MODEL_TIMEOUT' });
    expect(
      current.events.find((e) => e.event === 'rag.answer.model'),
    ).toMatchObject({ failure: { phase: 'invoke', deadline: 'model' } });
    const snapshot = JSON.stringify(current.events);
    reject(new Error('private late failure'));
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.stringify(current.events)).toBe(snapshot);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps diagnostics best effort when error properties throw', async () => {
    const error = Object.defineProperty({}, 'name', {
      get() {
        throw Error('private getter');
      },
    });
    const current = session();
    await withAnswerTelemetry(current.telemetry, () =>
      invokeAnswerModel(async () => {
        captureModelFailure(error, 'fetch');
        return { content: 'ok' };
      }),
    );
    expect(
      current.events.find((e) => e.event === 'rag.answer.model'),
    ).not.toHaveProperty('failure');
  });
});
