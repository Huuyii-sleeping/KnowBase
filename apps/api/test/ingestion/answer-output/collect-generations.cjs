const { modelFailure } = require('./model-failure.cjs');

async function collectGenerations(
  cases,
  generate,
  save,
  report,
  { repeats = 3, stopped = () => null } = {},
) {
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const { id, question, source } of cases) {
      let record = { id, repeat };
      try {
        // Review labels must not reach the model callback.
        record = {
          ...record,
          status: 'ok',
          result: await generate({ id, question, source }),
        };
      } catch (error) {
        record = { ...record, status: 'error', ...modelFailure(error) };
        // Production failure categories may omit the SDK cause. The send-layer
        // meter remains authoritative about why evaluation must stop.
        const reason = stopped();
        if (reason) {
          record.blocked = true;
          if (reason !== 'model-http-error') record.stopReason = reason;
        }
      }
      await save(`r${repeat}-${id}.json`, record);
      report.records.push(record);
      if (record.blocked) {
        report.status = record.stopReason
          ? 'stopped-evaluation-budget'
          : 'blocked-model-service';
        return;
      }
      const reason = stopped();
      if (reason) {
        report.status = 'stopped-evaluation-budget';
        report.stopReason = reason;
        return;
      }
    }
  }
  report.status = 'collected-requires-semantic-review';
}
module.exports = { collectGenerations };
