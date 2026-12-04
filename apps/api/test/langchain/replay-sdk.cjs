const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
const { sha } = require('../vector-migration/quote-coverage-input.cjs');
async function replaySdk(batches, retrievalRecords) {
  const prompts = new (load(
    'answer/answer-prompt.service.js',
  ).AnswerPromptService)();
  const { ConfigService } = apiRequire('@nestjs/config');
  let current,
    captured,
    requestCount = 0;
  const upstream = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    captured = JSON.parse(body);
    requestCount++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(current));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const sdkRows = [];
  try {
    const { LiteLlmChatModelService } = load(
      'answer/litellm-chat-model.service.js',
    );
    const { AnswerGenerationService } = load(
      'answer/answer-generation.service.js',
    );
    const { AnswerTelemetry, withAnswerTelemetry } = load(
      'observability/answer-telemetry.js',
    );
    const generation = new AnswerGenerationService(
      new LiteLlmChatModelService(
        new ConfigService({
          LITELLM_API_KEY: 'offline-only',
          LITELLM_BASE_URL: `http://127.0.0.1:${upstream.address().port}/v1`,
        }),
      ),
      prompts,
    );
    for (const { name, data, logs } of batches) {
      for (let index = 0; index < data.records.length; index++) {
        const record = data.records[index],
          log = logs[index];
        current = log.response;
        const items = retrievalRecords.find(
          (x) =>
            x.queryId === record.id && x.round === 1 && x.trace.bgeSelected,
        ).trace.context.items;
        const previous = record.result,
          events = [],
          telemetry = new AnswerTelemetry((e) => events.push(e));
        const result = await withAnswerTelemetry(telemetry, () =>
          generation.generate(previous.attempts[0].prompt, items),
        );
        telemetry.finish({ status: 'success' });
        assert.equal(result.attempts.length, 1);
        for (const key of ['answer', 'status', 'claims', 'sourceIds'])
          assert.deepEqual(result[key], previous[key]);
        assert.deepEqual(captured.messages, log.messages);
        for (const [key, value] of Object.entries({
          model: 'deepseek-flash',
          thinking: { type: 'disabled' },
          stream: false,
          max_tokens: 4096,
          temperature: 0,
        }))
          assert.deepEqual(captured[key], value);
        const event = events.find((e) => e.event === 'rag.answer.model');
        assert.deepEqual(event.usage, {
          inputTokens: current.usage.prompt_tokens,
          outputTokens: current.usage.completion_tokens,
          totalTokens: current.usage.total_tokens,
        });
        assert.equal(event.returnedModel, 'deepseek-flash');
        assert.equal(
          event.cacheReadTokens,
          current.usage.prompt_tokens_details.cached_tokens,
        );
        sdkRows.push({
          batch: name,
          round: record.round,
          queryId: record.id,
          variant: record.variant,
          responseSha256: sha(JSON.stringify(current)),
          equal: true,
        });
      }
    }
  } finally {
    await new Promise((resolve) => {
      upstream.close(resolve);
      upstream.closeAllConnections();
    });
  }
  return { rows: sdkRows, requestCount };
}
module.exports = { replaySdk };
