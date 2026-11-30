const { modelFailure } = require('./model-failure.cjs');

async function collectGenerations(cases, generate, save, report) {
  for (let repeat = 1; repeat <= 3; repeat++) {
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
      }
      await save(`r${repeat}-${id}.json`, record);
      report.records.push(record);
      if (record.blocked) {
        report.status = 'blocked-model-service';
        return;
      }
    }
  }
  report.status = 'collected-requires-semantic-review';
}
module.exports = { collectGenerations };
