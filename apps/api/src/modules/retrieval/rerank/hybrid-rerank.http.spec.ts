import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AnswerTelemetry,
  withAnswerTelemetry,
} from '../../observability/answer-telemetry';
import { TelemetryEvent } from '../../observability/answer-telemetry.types';
import { BGE_MODEL, BgeHttpService } from './bge-http.service';
import { candidate } from './bge.fixture';
import { HybridRerankService } from './hybrid-rerank.service';
import { RerankService } from './rerank.service';
import { selectBm25Fallback } from './bm25-fallback-selection';

const servers: Server[] = [];
const pool = [candidate('a', 2), candidate('b', 1)];
const options = { topK: 2 };
const query = '正文证据';
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fixture(
  inputPool = pool,
  inputQuery = query,
  inputOptions = options,
) {
  let mode = 'normal';
  let calls = 0;
  let closedStalls = 0;
  let release: (() => void) | undefined;
  const server = createServer(async (req, res) => {
    let bytes = '';
    for await (const part of req) bytes += part;
    calls++;
    const body = JSON.parse(bytes);
    const success = () =>
      res.end(
        JSON.stringify({
          requestId: body.requestId,
          model: BGE_MODEL,
          scores: inputPool.map((item) => ({
            id: item.chunkId,
            score: item.chunkId === 'a' ? -2 : 2,
          })),
        }),
      );
    if (mode === 'disconnect') return res.destroy();
    if (mode === 'busy') {
      res.statusCode = 503;
      return res.end(JSON.stringify({ error: 'model busy' }));
    }
    if (mode === 'invalid') return res.end('{}');
    if (mode === 'body-stall') {
      res.once('close', () => closedStalls++);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.flushHeaders();
      res.write('{');
      return;
    }
    if (mode === 'hold') {
      release = success;
      return;
    }
    success();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const model = new BgeHttpService(
    new ConfigService({
      BGE_RERANK_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      // Small fixture budgets exercise real HTTP cancellation without slowing CI.
      BGE_RERANK_TIMEOUT_MS: 1000,
      BGE_RERANK_COOLDOWN_MS: 200,
    }),
  );
  const rule = new RerankService();
  const service = new HybridRerankService(rule, model);
  const events: TelemetryEvent[] = [];
  const invoke = () =>
    withAnswerTelemetry(new AnswerTelemetry((e) => events.push(e)), () =>
      service.rerank(inputQuery, inputPool, inputOptions),
    );
  return {
    mode: (value: string) => {
      mode = value;
    },
    calls: () => calls,
    closedStalls: () => closedStalls,
    release: () => release?.(),
    events,
    invoke,
    fallback: selectBm25Fallback(
      inputQuery,
      inputPool,
      rule.rerank(inputQuery, inputPool, inputOptions),
      inputOptions,
    ).items,
  };
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(async (server) => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }),
  );
});

describe('hybrid rerank recovery through real HTTP', () => {
  it.each([
    ['disconnect', 'unavailable'],
    ['busy', 'runtime_busy'],
    ['invalid', 'invalid_response'],
    ['body-stall', 'timeout'],
  ])(
    'releases admission after %s, skips cooldown and recovers model order',
    async (mode, reason) => {
      const f = await fixture();
      f.mode(mode);
      expect(await f.invoke()).toEqual(f.fallback);
      expect(await f.invoke()).toEqual(f.fallback);
      expect(f.calls()).toBe(1);
      await delay(250);
      f.mode('normal');
      expect((await f.invoke()).map((item) => item.chunkId)).toEqual([
        'b',
        'a',
      ]);
      expect(f.calls()).toBe(2);
      expect(
        f.events
          .filter((e) => e.event === 'rag.answer.rerank')
          .map((e) => e.reason),
      ).toEqual([reason, 'cooldown', 'model_selected']);
      expect(
        f.events.filter(
          (e) =>
            e.event === 'rag.answer.rerank' &&
            e.strategy === 'rule_anchors_rrf',
        ),
      ).toHaveLength(2);
      if (mode === 'body-stall') expect(f.closedStalls()).toBe(1);
    },
  );

  it('bypasses overlapping HTTP inference then admits the next request', async () => {
    const f = await fixture();
    f.mode('hold');
    const pending = f.invoke();
    for (let i = 0; f.calls() === 0 && i < 100; i++) await delay(1);
    expect(f.calls()).toBe(1);
    expect(await f.invoke()).toEqual(f.fallback);
    expect(f.calls()).toBe(1);
    f.release();
    expect((await pending)[0].chunkId).toBe('b');
    f.mode('normal');
    expect((await f.invoke())[0].chunkId).toBe('b');
    expect(f.calls()).toBe(2);
    expect(
      f.events
        .filter((e) => e.event === 'rag.answer.rerank')
        .map((e) => e.reason),
    ).toEqual(['api_busy', 'model_selected', 'model_selected']);
  });
});

describe('BM25 fallback through real HTTP', () => {
  it('selects the approved lexical fallback on overlap, server busy and cooldown, then recovers', async () => {
    const input = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({
      ...candidate(id, 10 - i),
      content: i === 5 ? '校准材料' : '校准流程',
    }));
    const f = await fixture(input, '校准材料', { topK: 5 });
    f.mode('hold');
    const first = f.invoke();
    for (let i = 0; f.calls() === 0 && i < 100; i++) await delay(1);
    expect(await f.invoke()).toEqual(f.fallback);
    f.release();
    await first;
    f.mode('busy');
    expect(await f.invoke()).toEqual(f.fallback);
    expect(await f.invoke()).toEqual(f.fallback);
    await delay(250);
    f.mode('normal');
    await f.invoke();
    expect(
      f.events
        .filter(
          (e) =>
            e.event === 'rag.answer.rerank' &&
            e.strategy === 'rule_anchors_bm25',
        )
        .map((e) => e.reason),
    ).toEqual(['api_busy', 'runtime_busy', 'cooldown']);
    expect(
      f.events.filter(
        (e) => e.event === 'rag.answer.rerank' && e.path === 'bge',
      ),
    ).toHaveLength(2);
  });
});
