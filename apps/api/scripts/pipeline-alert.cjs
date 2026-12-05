const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');
const {
  MESSAGE_QUEUE_BINDINGS,
} = require('../dist/src/modules/message-queue/message-queue.constants.js');

const routes = MESSAGE_QUEUE_BINDINGS.flatMap(([consumer, keys]) =>
  keys.map((routing_key) => ({ consumer, routing_key })),
);

function seconds(env, key, fallback) {
  const value = Number(env[key] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 86400)
    throw new Error(key + ' must be an integer from 1 through 86400');
  return value;
}

async function readAlerts(env) {
  const deliveryAge = seconds(env, 'PIPELINE_DELIVERY_ALERT_SECONDS', 300);
  const parseAge = seconds(env, 'PIPELINE_PARSE_ALERT_SECONDS', 1800);
  const failureWindow = seconds(env, 'PIPELINE_DEAD_ALERT_WINDOW_SECONDS', 900);
  if (!env.KNOWBASE_MONITOR_DATABASE_URL)
    throw new Error('KNOWBASE_MONITOR_DATABASE_URL is required');
  const client = new Client({
    connectionString: env.KNOWBASE_MONITOR_DATABASE_URL,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 7000,
  });
  try {
    await client.connect();
    const { rows } = await client.query(
      readFileSync(join(__dirname, 'pipeline-status.sql'), 'utf8'),
      [JSON.stringify(routes), deliveryAge, parseAge, failureWindow],
    );
    return rows;
  } finally {
    await client.end();
  }
}

async function run(env) {
  let alerts;
  try {
    alerts = await readAlerts(env);
  } catch (error) {
    // Driver errors can include connection details. Expose only a diagnostic code.
    alerts = [
      { check_name: 'monitor_unavailable', code: error.code ?? 'CHECK_FAILED' },
    ];
  }
  const report = { event: 'knowbase.pipeline.check', alerts };
  console.log(JSON.stringify(report));
  if (!alerts.length) return 0;

  if (env.KNOWBASE_PIPELINE_ALERT_WEBHOOK_URL) {
    try {
      const response = await fetch(env.KNOWBASE_PIPELINE_ALERT_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(report),
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error('Webhook rejected alert');
    } catch {
      console.error(
        JSON.stringify({ event: 'knowbase.pipeline.notification_failed' }),
      );
      return 2;
    }
  }
  return alerts.some((alert) => alert.check_name === 'monitor_unavailable')
    ? 2
    : 1;
}

if (require.main === module) {
  void run(process.env).then((code) => {
    process.exitCode = code;
  });
}

module.exports = { readAlerts };
