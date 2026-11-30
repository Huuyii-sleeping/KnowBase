const path = require('node:path');
const { writeFileSync } = require('node:fs');
const { load } = require('../runtime.cjs');
const { installTelemetry } = require('./telemetry.cjs');
const { requireFlash } = require('../answer-output/evaluation-model.cjs');
requireFlash(process.env.DEEPSEEK_MODEL);
const trace = installTelemetry({
  Hybrid: load('retrieval/rerank/hybrid-rerank.service.js')
    .HybridRerankService,
  Bge: load('retrieval/rerank/bge-http.service.js').BgeHttpService,
  answerOrigin: new URL(
    process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
  ).origin,
  output: process.env.QUALITY_TELEMETRY_FILE,
});
globalThis.fetch = trace.fetch;
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { ConfigService } = require('@nestjs/config');
const { AppModule } = require('../../../dist/src/app.module.js');
const protocol = require('../../../../../benchmarks/ingestion-acceptance-v1/protocol.json');
(async () => {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.use(trace.middleware);
  const config = app.get(ConfigService);
  const effective = Object.fromEntries(
    Object.keys(protocol.configuration).map((key) => [
      key,
      String(config.get(key)),
    ]),
  );
  writeFileSync(
    path.join(
      path.dirname(process.env.QUALITY_TELEMETRY_FILE),
      'effective-config.json',
    ),
    JSON.stringify(effective, null, 2) + '\n',
    { flag: 'wx' },
  );
  await app.listen(Number(process.env.PORT), '127.0.0.1');
})().catch(() => {
  console.error('Isolated quality API failed');
  process.exitCode = 1;
});
