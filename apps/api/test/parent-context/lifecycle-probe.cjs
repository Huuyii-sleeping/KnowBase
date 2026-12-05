// Private IPC probe. Never mounted as an HTTP route or used in production.
function validateProbe(message) {
  if (
    ![1, 4, 8].includes(message.concurrency) ||
    !Number.isSafeInteger(message.count) ||
    message.count < 1 ||
    message.count > 24 ||
    !['child', 'expanded'].includes(message.variant) ||
    !Array.isArray(message.items) ||
    message.items.length > 5 ||
    typeof message.question !== 'string' ||
    message.question.length > 1000 ||
    typeof message.userId !== 'string'
  )
    throw Error('Invalid bounded context probe');
}
async function parentContextProbe(app, load, message) {
  validateProbe(message);
  const service = (file, name) => app.get(load('modules/' + file)[name]);
  const source = app.get(require('typeorm').DataSource);
  const { User } = load('modules/users/entities/user.entity.js');
  const user = await source
    .getRepository(User)
    .findOneByOrFail({ id: message.userId });
  if (!user.active) throw Error('Inactive fixture principal');
  const prompts = service(
    'answer/answer-prompt.service.js',
    'AnswerPromptService',
  );
  const context = service(
    'answer/answer-context.service.js',
    'AnswerContextService',
  );
  const expanded = service(
    'answer/answer-parent-context.service.js',
    'AnswerParentContextService',
  );
  const run = async (variant) => {
    const start = performance.now();
    const result =
      variant === 'child'
        ? context.build(message.question, message.items)
        : await expanded.build(message.question, message.items, user);
    const bytes = Buffer.byteLength(prompts.repair(result.prompt));
    return {
      elapsedMs: performance.now() - start,
      count: result.items.length,
      promptBytes: result.promptBytes,
      repairedBytes: bytes,
      ids: result.items.map((x) => x.chunkId),
      expansion: result.expansion,
      itemContents: message.includeContents
        ? result.items.map((x) => x.content)
        : undefined,
    };
  };
  const rows = [];
  // Closed-loop bounded batches; no model generation and no unbounded task queue.
  for (let offset = 0; offset < message.count; offset += message.concurrency) {
    rows.push(
      ...(await Promise.all(
        Array.from(
          { length: Math.min(message.concurrency, message.count - offset) },
          () => run(message.variant),
        ),
      )),
    );
  }
  return rows;
}
module.exports = { parentContextProbe, validateProbe };
