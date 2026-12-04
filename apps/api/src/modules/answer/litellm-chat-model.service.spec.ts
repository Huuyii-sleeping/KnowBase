import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatModelService } from './chat-model.service';
import {
  AnswerTelemetry,
  withAnswerTelemetry,
} from '../observability/answer-telemetry';
import { TelemetryEvent } from '../observability/answer-telemetry.types';
import { runWithAnswerDeadline } from './answer-execution';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((r) => {
          s.close(() => r());
          s.closeAllConnections();
        }),
    ),
  );
});
async function endpoint(handler: Parameters<typeof createServer>[0]) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', resolve),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}
const config = (url: string) =>
  new ConfigService({
    LITELLM_BASE_URL: url,
    LITELLM_API_KEY: 'gateway-only-key',
    DEEPSEEK_API_KEY: 'must-not-leak',
  });
const completion = {
  id: 'test',
  object: 'chat.completion',
  created: 1,
  model: 'deepseek-flash',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: 'answer' },
      finish_reason: 'stop',
    },
  ],
  usage: {
    prompt_tokens: 12,
    completion_tokens: 8,
    total_tokens: 20,
    prompt_tokens_details: { cached_tokens: 7 },
  },
};

describe('LiteLLM chat adapter', () => {
  it('sends the gateway key and fixed answer parameters; records route and cache usage', async () => {
    let request: any, auth: string | undefined;
    const url = await endpoint(async (req, res) => {
      let body = '';
      for await (const p of req) body += p;
      request = JSON.parse(body);
      auth = req.headers.authorization;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(completion));
    });
    const events: TelemetryEvent[] = [];
    const telemetry = new AnswerTelemetry((e) => events.push(e));
    expect(
      await withAnswerTelemetry(telemetry, () =>
        new ChatModelService(config(url)).generate('private prompt'),
      ),
    ).toBe('answer');
    telemetry.finish({ status: 'success' });
    expect(auth).toBe('Bearer gateway-only-key');
    expect(request).toMatchObject({
      model: 'deepseek-flash',
      stream: false,
      thinking: { type: 'disabled' },
      max_tokens: 4096,
      temperature: 0,
    });
    expect(
      events.find((e) => e.event === 'rag.answer.model'),
    ).toMatchObject({
      gateway: { provider: 'litellm', revision: '1.112.0' },
      cacheReadTokens: 7,
      usage: { totalTokens: 20 },
    });
    expect(JSON.stringify(events)).not.toMatch(
      /private prompt|gateway-only-key|must-not-leak/,
    );
  });
  it.each([401, 402, 429, 503])(
    'does not add SDK retries or a direct fallback for HTTP %s',
    async (status) => {
      let calls = 0;
      const url = await endpoint(async (req, res) => {
        for await (const _ of req) {
        }
        calls++;
        res.writeHead(status, {
          'content-type': 'application/json',
          'retry-after': '10',
        });
        res.end(
          JSON.stringify({ error: { message: 'private upstream' } }),
        );
      });
      await expect(
        new ChatModelService(config(url)).generate('x'),
      ).rejects.toThrow();
      expect(calls).toBe(1); // Retry-After 10s exceeds the existing recovery wait budget.
    },
  );
  it('propagates caller cancellation to the gateway HTTP connection', async () => {
    let ready!: () => void, closed!: () => void;
    const entered = new Promise<void>((r) => (ready = r)),
      disconnected = new Promise<void>((r) => (closed = r));
    const url = await endpoint(async (req, res) => {
      for await (const _ of req) {
      }
      res.on('close', closed);
      ready();
    });
    const controller = new AbortController();
    const work = runWithAnswerDeadline(
      () => new ChatModelService(config(url)).generate('x'),
      controller.signal,
    );
    const rejected = expect(work).rejects.toMatchObject({
      code: 'ANSWER_CANCELLED',
    });
    await entered;
    controller.abort();
    await rejected;
    await Promise.race([
      disconnected,
      new Promise((_, reject) =>
        setTimeout(() => reject(Error('Connection not closed')), 1000),
      ),
    ]);
  });
  it('rejects an unexpected returned model without selecting another provider', async () => {
    let calls = 0;
    const url = await endpoint(async (req, res) => {
      for await (const _ of req) {
      }
      calls++;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({ ...completion, model: 'unexpected-model' }),
      );
    });
    await expect(
      new ChatModelService(config(url)).generate('x'),
    ).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_ERROR' });
    expect(calls).toBe(1);
  });
  it('does not reuse the supplier key when the gateway key is absent', () => {
    expect(
      () =>
        new ChatModelService(
          new ConfigService({
            CHAT_MODEL_PROVIDER: 'litellm',
            DEEPSEEK_API_KEY: 'secret',
          }),
        ),
    ).toThrow('LITELLM_API_KEY is required');
  });
});
