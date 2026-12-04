const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
test('gateway config has one explicit Flash route, no retries/fallbacks/caching and enables cancellation', () => {
  const c = JSON.parse(
    fs.readFileSync('services/model-gateway/config.json', 'utf8'),
  );
  assert.equal(c.model_list.length, 1);
  assert.equal(c.model_list[0].model_name, 'deepseek-flash');
  assert.equal(c.model_list[0].litellm_params.model, 'deepseek/deepseek-flash');
  for (const v of [
    c.model_list[0].litellm_params,
    c.router_settings,
    c.litellm_settings,
  ])
    assert.equal(v.num_retries, 0);
  for (const k of [
    'fallbacks',
    'context_window_fallbacks',
    'content_policy_fallbacks',
  ])
    assert.deepEqual(c.router_settings[k], []);
  assert.equal(c.general_settings.cancel_on_disconnect, true);
  assert.equal(c.litellm_settings.cache, false);
  assert.equal(c.litellm_settings.drop_params, false);
  assert.equal(c.litellm_settings.turn_off_message_logging, true);
});
test('paid compare rejects Pro and invalid rounds before reading credentials or archives', async () => {
  const { run } = require('./compare.cjs');
  await assert.rejects(
    run('/must-not-exist', { model: 'deepseek-v4-pro', rounds: 1 }),
  );
  await assert.rejects(
    run('/must-not-exist', { model: 'deepseek-flash', rounds: 2 }),
  );
});

test('explicit continuation requires the exact stopped first-round pairs; never accepts duplicate or completed archives', () => {
  const { CASE_IDS, assertPreviousRound } = require('./compare-input.cjs');
  const old = {
    status: 'stopped-no-automatic-continuation',
    plan: { model: 'deepseek-flash', cases: CASE_IDS },
    records: CASE_IDS.flatMap((id) =>
      ['direct', 'gateway'].map((variant) => ({ id, variant, round: 1 })),
    ),
  };
  assert.doesNotThrow(() => assertPreviousRound(old, 'deepseek-flash'));
  for (const changed of [
    { ...old, status: 'collected-requires-semantic-review' },
    { ...old, records: old.records.slice(1) },
    { ...old, records: [...old.records.slice(1), old.records[1]] },
    { ...old, plan: { ...old.plan, model: 'deepseek-v4-pro' } },
  ])
    assert.throws(() => assertPreviousRound(changed, 'deepseek-flash'));
});
