const assert = require('node:assert/strict');

function budgetError(reason) {
  return Object.assign(
    new Error('Evaluation stopped before sending another model request'),
    { code: 'EVALUATION_STOPPED', reason },
  );
}

function requestBudget({ model, maxCalls, maxTokens }) {
  for (const limit of [maxCalls, maxTokens])
    assert.ok(
      Number.isSafeInteger(limit) && limit > 0,
      'Invalid request budget',
    );
  let calls = 0,
    observed = 0,
    charged = 0,
    unknown = 0,
    stopReason = null;
  let promptTokens = 0,
    completionTokens = 0,
    cacheHitTokens = 0,
    cacheMissTokens = 0,
    cacheMeasuredCalls = 0;
  const deny = (reason) => {
    stopReason = reason;
    throw budgetError(reason);
  };
  return {
    reserve(body) {
      if (stopReason) throw budgetError(stopReason);
      if (
        body.model !== model ||
        body.thinking?.type !== 'disabled' ||
        body.stream !== false ||
        !Array.isArray(body.messages)
      )
        deny('request-policy-mismatch');
      if (!Number.isSafeInteger(body.max_tokens) || body.max_tokens <= 0)
        deny('missing-output-budget');
      // A conservative byte-based reservation, not the provider tokenizer or a billing guarantee.
      const reservation =
        Buffer.byteLength(JSON.stringify(body.messages), 'utf8') +
        body.max_tokens +
        256;
      if (calls >= maxCalls) deny('call-limit');
      if (charged + reservation > maxTokens)
        deny('token-reservation-limit');
      calls++;
      charged += reservation;
      let settled = false;
      return {
        settle(usage, failure) {
          assert.ok(!settled, 'Reservation already settled');
          settled = true;
          const fields = [
            'prompt_tokens',
            'completion_tokens',
            'total_tokens',
          ];
          const valid =
            usage &&
            fields.every(
              (k) => Number.isSafeInteger(usage[k]) && usage[k] >= 0,
            ) &&
            usage.total_tokens ===
              usage.prompt_tokens + usage.completion_tokens;
          if (valid) {
            charged += usage.total_tokens - reservation;
            observed += usage.total_tokens;
            promptTokens += usage.prompt_tokens;
            completionTokens += usage.completion_tokens;
            const hits =
              usage.prompt_cache_hit_tokens ??
              usage.prompt_tokens_details?.cached_tokens;
            if (
              Number.isSafeInteger(hits) &&
              hits >= 0 &&
              hits <= usage.prompt_tokens
            ) {
              cacheMeasuredCalls++;
              cacheHitTokens += hits;
              cacheMissTokens += usage.prompt_tokens - hits;
            }
          } else unknown++;
          if (failure || !valid)
            stopReason = failure || 'unmeasured-usage';
          else if (charged >= maxTokens) stopReason = 'token-limit';
        },
      };
    },
    snapshot() {
      return {
        model,
        maxCalls,
        maxTokens,
        calls,
        observedTokens: observed,
        accountedTokens: charged,
        unknownUsageCalls: unknown,
        promptTokens,
        completionTokens,
        cacheHitTokens,
        cacheMissTokens,
        cacheMeasuredCalls,
        stopReason,
      };
    },
    halt(reason) {
      stopReason = reason;
    },
  };
}
module.exports = { requestBudget, budgetError };
