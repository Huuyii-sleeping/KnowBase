const assert = require('node:assert/strict');

async function recovery(page, base, env, id, question) {
  for (const scenario of [
    {
      route: '/api/v1/search/hybrid',
      path: '/search',
      input: '检索问题',
      submit: '开始检索',
      success: 'notes',
    },
    {
      route: '/api/v1/rag/answer',
      path: '/ask',
      input: '向知识库提问',
      submit: '发送问题',
      success: '[S1]',
    },
  ]) {
    let payload;
    await page.route(
      '**' + scenario.route,
      async (route) => {
        payload = route.request().postData();
        await route.fulfill({
          status: 504,
          json: { statusCode: 504, code: 'ANSWER_TIMEOUT' },
        });
      },
      { times: 1 },
    );
    await page.goto(base + scenario.path);
    await page.getByRole('textbox', { name: scenario.input }).fill(question);
    await page.getByRole('button', { name: scenario.submit }).click();
    await page.getByText('这次处理用时较长，请稍后重试。').waitFor();
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(scenario.route)),
      page.getByRole('button', { name: '重新尝试' }).click(),
    ]);
    assert.ok(response.ok());
    assert.equal(response.request().postData(), payload);
    await page.getByText(scenario.success, { exact: false }).first().waitFor();
  }

  const generations = async () => {
    const rows = await env.source.query(
      'SELECT pipeline, generation FROM kh_index_head WHERE document_id=$1 ORDER BY pipeline',
      [id],
    );
    return Object.fromEntries(
      rows.map((row) => [row.pipeline, row.generation]),
    );
  };
  await page.goto(base + '/index-upgrades');
  await page.getByLabel(/文档 ID/).fill(id);
  await page.getByRole('button', { name: '生成升级预览' }).click();
  await page.getByRole('button', { name: '启动批次' }).waitFor();
  await env.arm(
    'stage5-rag-activation-failure',
    'activate.rag.before',
    'pause',
    {
      documentId: id,
      throwAfter: true,
    },
  );
  await page.getByRole('button', { name: '启动批次' }).click();
  await env.paused('stage5-rag-activation-failure');
  try {
    await page.getByRole('button', { name: '暂停投递' }).waitFor();
    const document = await page.context().newPage();
    const session = await page.evaluate(() => Object.entries(sessionStorage));
    await document.addInitScript((entries) => {
      for (const [key, value] of entries) sessionStorage.setItem(key, value);
    }, session);
    await document.goto(base + '/documents/' + id);
    await document.getByRole('button', { name: '查看状态' }).click();
    await document.getByText(/向量 · v\d+ · 当前版本 · 执行中/).waitFor();
    await document.close();
  } finally {
    await env.release('stage5-rag-activation-failure');
  }
  await page
    .getByRole('button', { name: '重试向量' })
    .waitFor({ timeout: 45000 });
  await page
    .getByRole('button', { name: /^向量：(失败|激活结果待核实)/ })
    .waitFor();
  await page.getByText(/构建失败，可重试|激活结果待核实，请重试核对/).waitFor();
  await page.getByRole('heading', { name: '本轮已结束' }).waitFor();
  const before = await generations();
  await page.getByRole('button', { name: '重试向量' }).click();
  await page
    .getByRole('button', { name: '向量：已激活（当前有效）' })
    .waitFor({ timeout: 45000 });
  const after = await generations();
  assert.notEqual(after.rag, before.rag);
  assert.equal(after.search, before.search);
  assert.equal(after.kg, before.kg);
}

module.exports = { recovery };
