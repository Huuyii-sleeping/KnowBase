const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');
const { traceBgeScore } = require('./fullchain-bge.cjs');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
async function answerHttp(runtime, data, config, user) {
  const { Module, ValidationPipe, Logger } = apiRequire('@nestjs/common');
  const { NestFactory } = apiRequire('@nestjs/core');
  Logger.overrideLogger(['warn', 'error']);
  const build = (file, name, ...args) => new (load(file)[name])(...args);
  const { Document } = load('documents/entities/document.entity.js');
  const repository = runtime.source.getRepository(Document);
  const access = build(
    'authorization/document-access.service.js',
    'DocumentAccessService',
    repository,
  );
  const documents = build(
    'documents/document-query.service.js',
    'DocumentQueryService',
    repository,
    {
      findByContentId: async () => {
        throw Error('No body store needed for already indexed sources');
      },
    },
    access,
  );
  const vectors = new Map(
    data.queries.map((item) => [item.question, item.vector]),
  );
  const query = build(
    'rag/rag-query.service.js',
    'RagQueryService',
    {
      embedQuery: async (text) => {
        if (!vectors.has(text)) throw Error('Unknown frozen query');
        return vectors.get(text);
      },
    },
    runtime.gateway,
    documents,
  );
  const bge = build(
    'retrieval/rerank/bge-http.service.js',
    'BgeHttpService',
    config,
  );
  const rerank = build(
    'retrieval/rerank/hybrid-rerank.service.js',
    'HybridRerankService',
    build('retrieval/rerank/rerank.service.js', 'RerankService'),
    bge,
  );
  const hybrid = build(
    'search/hybrid-search.service.js',
    'HybridSearchService',
    query,
    rerank,
  );
  const retrieval = build(
    'answer/answer-retrieval.service.js',
    'AnswerRetrievalService',
    hybrid,
    { search: async () => ({ items: [] }) },
    build('answer/graph-intent.service.js', 'GraphIntentService'),
  );
  const prompts = build(
    'answer/answer-prompt.service.js',
    'AnswerPromptService',
  );
  const context = build(
    'answer/answer-context.service.js',
    'AnswerContextService',
    prompts,
  );
  const model = build(
    'answer/deepseek-chat-model.service.js',
    'DeepSeekChatModelService',
    config,
  );
  const generation = build(
    'answer/answer-generation.service.js',
    'AnswerGenerationService',
    model,
    prompts,
  );
  const citations = build(
    'answer/answer-citation.service.js',
    'AnswerCitationService',
  );
  const observability = build(
    'observability/observability.service.js',
    'ObservabilityService',
    config,
  );
  const sourceAccess = build(
    'answer/answer-source-access.service.js',
    'AnswerSourceAccessService',
    build(
      'answer/answer-source-access.store.js',
      'AnswerSourceAccessStore',
      runtime.source,
      access,
    ),
  );
  const answer = build(
    'answer/answer.service.js',
    'AnswerService',
    retrieval,
    context,
    generation,
    citations,
    observability,
    sourceAccess,
  );
  const scope = new AsyncLocalStorage(),
    completed = new Map();
  const capture = (object, method, wrap) => {
    const original = object[method].bind(object);
    object[method] = (...args) => wrap(original, args, scope.getStore());
  };
  capture(query, 'recall', async (original, args, trace) => {
    const result = await original(...args);
    if (trace) trace.recalls.push(result);
    return result;
  });
  capture(bge, 'score', traceBgeScore);
  capture(rerank, 'rerank', async (original, args, trace) => {
    if (trace) trace.merged = args[1];
    const result = await original(...args);
    if (trace) {
      trace.reranked = result;
      trace.bgeSelected = result.every((item) =>
        Number.isFinite(item.rerankModelScore),
      );
    }
    return result;
  });
  capture(context, 'build', (original, args, trace) => {
    const result = original(...args);
    if (trace) trace.context = result;
    return result;
  });
  capture(generation, 'generate', async (original, args, trace) => {
    const result = await original(...args);
    if (trace) trace.generation = result;
    return result;
  });
  capture(observability, 'startAnswerTrace', (original, args, trace) => {
    const result = original(...args);
    if (trace) trace.requestId = result.requestId;
    return result;
  });
  capture(answer, 'answer', async (original, args) => {
    const trace = { recalls: [] };
    try {
      return await scope.run(trace, () => original(...args));
    } finally {
      completed.set(trace.requestId, trace);
    }
  });
  const { AnswerController } = load('answer/answer.controller.js'),
    { AnswerService } = load('answer/answer.service.js'),
    { AnswerRequestBudgetService } = load(
      'answer/answer-request-budget.service.js',
    );
  class EvaluationModule {}
  Module({
    controllers: [AnswerController],
    providers: [
      { provide: AnswerService, useValue: answer },
      {
        provide: AnswerRequestBudgetService,
        useValue: { reserve: async () => {} },
      },
    ],
  })(EvaluationModule);
  const app = await NestFactory.create(EvaluationModule, {
    logger: ['warn', 'error'],
  });
  const token = randomUUID();
  app.use((req, res, next) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.status(401).end();
      return;
    }
    req.user = user;
    next();
  });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.listen(0, '127.0.0.1');
  const address = await app.getUrl();
  return {
    origin: address,
    async request(question) {
      const started = performance.now();
      const response = await fetch(address + '/api/v1/rag/answer', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ question, topK: 5 }),
        signal: AbortSignal.timeout(55000),
      });
      const body = await response.json(),
        requestId = response.headers.get('x-request-id');
      // The controller can publish before service finalizers run; wait for the same request trace.
      for (let i = 0; requestId && !completed.has(requestId) && i < 100; i++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const trace = completed.get(requestId);
      completed.delete(requestId);
      return {
        httpStatus: response.status,
        elapsedMs: performance.now() - started,
        response: body,
        trace,
      };
    },
    async close() {
      await app.close();
      await observability.onModuleDestroy();
    },
  };
}
module.exports = { answerHttp };
