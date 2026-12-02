const assert = require('node:assert/strict');
const path = require('node:path');
const { createServer } = require('node:net');
const { mkdir, writeFile } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const {
  LifecycleEnvironment,
  eventually,
} = require('../../access-lifecycle/environment.cjs');
const { recovery } = require('./recovery.cjs');
const { fixtures, pdf } = require('../fixtures.cjs');
const { root } = require('../acceptance/environment.cjs');
const { cleanupAll } = require('../complex-quality/delivery-environment.cjs');

const questions = {
  'guide.md': ['项目29', '页码或位置未知'],
  'notes.txt': ['失败后允许重试', '页码或位置未知'],
  'costs.xlsx': ['存储', '工作表 费用 · A2:B3'],
  'review.docx': ['审核通过后建立索引', '页码或位置未知'],
  'slides.pptx': ['第2页', '第 2 张幻灯片'],
  'pages.pdf': ['Retry preserves the active index.', '第 2 页'],
  'rotated.pdf': ['Rotated evidence appears on page two.', '第 2 页'],
  'scan.pdf': ['Manually transcribed scan evidence.', '页码或位置未知'],
};
const mimeTypes = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

async function port() {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const number = socket.address().port;
  await new Promise((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  return number;
}

async function loginBrowser(browser, base, password, account) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base + '/login');
  await page
    .locator('input')
    .nth(0)
    .fill('acceptance-' + account);
  await page.locator('input[type=password]').fill(password);
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/dashboard');
  return page;
}

async function upload(page, base, fixture) {
  await page.goto(base + '/documents');
  await page.getByRole('button', { name: '上传文档' }).first().click();
  await page.locator('input[type=file]').setInputFiles({
    name: fixture.name,
    mimeType: mimeTypes[fixture.name.split('.').at(-1)],
    buffer: fixture.data,
  });
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith('/api/v1/documents') &&
        r.request().method() === 'POST',
    ),
    page.getByRole('button', { name: '保存为草稿' }).click(),
  ]);
  assert.equal(response.status(), 201);
  return (await response.json()).id;
}

async function publish(page, base, env, api, id, fixture) {
  const detailUrl = base + '/documents/' + id;
  if (fixture.name === 'scan.pdf') {
    await eventually(
      async () => (await env.task(id))?.state === 'needs_review',
      'scan requires manual review',
      40000,
    );
    await page.goto(detailUrl);
    await page
      .getByText('待确认', { exact: false })
      .first()
      .waitFor({ timeout: 40000 });
    await api('PUT', '/documents/' + id + '/content', {
      markdown: questions[fixture.name][0],
    });
  } else {
    await env.ready(api, id);
    await page.goto(detailUrl);
    await eventually(
      async () =>
        (await page.locator('.markdown-body').allTextContents()).some((text) =>
          text.includes(fixture.facts[0]),
        ),
      'rendered content for ' + fixture.name,
      40000,
    );
  }
  await api('PATCH', '/documents/' + id, { visibility: 'PUBLIC' });
  await page.goto(detailUrl);
  await page.getByRole('button', { name: '提交审核', exact: true }).click();
  const [review] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().endsWith('/documents/' + id + '/review'),
    ),
    page.getByRole('button', { name: '通过并发布' }).click(),
  ]);
  assert.ok(review.ok(), 'Browser review returned ' + review.status());
  const doc = await review.json();
  await env.published(id, doc.version);
}

async function assertCitation(page, base, id, fixture) {
  const [question, label] = questions[fixture.name];
  await page.goto(base + '/ask');
  await page.getByRole('textbox', { name: '向知识库提问' }).fill(question);
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/v1/rag/answer')),
    page.getByRole('button', { name: '发送问题' }).click(),
  ]);
  assert.equal(response.status(), 201);
  const answer = await response.json();
  assert.equal(answer.status, 'answered');
  const citation = answer.citations.find((item) => item.documentId === id);
  assert.ok(
    citation?.sourceReference,
    'Answer must cite the published fixture',
  );
  const link = page
    .locator('a[href^="/sources/' + id + '?"]')
    .filter({ hasText: '[' + citation.sourceId + ']' });
  await link.click();
  await page.getByText(label, { exact: false }).first().waitFor();
  if (fixture.name === 'pages.pdf') {
    await page
      .getByRole('img', { name: '原件第 2 页引用高亮' })
      .waitFor({ timeout: 20000 });
  }
  if (fixture.name === 'rotated.pdf') {
    await page.getByText('当前引用定位到页。').waitFor();
    assert.equal(await page.getByRole('img', { name: /引用高亮/ }).count(), 0);
  }
  const resource =
    fixture.name === 'scan.pdf'
      ? await page.locator('iframe[title="原件"]').getAttribute('src')
      : await page
          .getByRole('link', { name: /打开 PDF 原件|下载原件核对/ })
          .getAttribute('href');
  if (fixture.name === 'pages.pdf' || fixture.name === 'rotated.pdf')
    assert.equal(new URL(resource, base).hash, '#page=2');
  const bytes = await page.request.get(new URL(resource, base).href);
  assert.equal(bytes.status(), 200);
  assert.deepEqual(await bytes.body(), fixture.data);
}

async function run(output, browsers) {
  const playwright = require(
    process.env.STAGE5_PLAYWRIGHT_MODULE || 'playwright-core',
  );
  const env = new LifecycleEnvironment();
  env.applicationEnvironment.PIPELINE_MAX_ATTEMPTS = '1';
  const evidence = [];
  let web;
  await mkdir(output, { recursive: false });
  try {
    await env.start(output);
    const { createServer: vite } = await import(
      pathToFileURL(
        path.join(root, 'apps/web/node_modules/vite/dist/node/index.js'),
      ).href
    );
    const webRoot = path.join(root, 'apps/web');
    process.chdir(webRoot);
    const webPort = await port();
    const base = 'http://127.0.0.1:' + webPort;
    web = await vite({
      root: webRoot,
      server: {
        host: '127.0.0.1',
        port: webPort,
        strictPort: true,
        proxy: { '/api': { target: env.baseUrl, changeOrigin: true } },
      },
    });
    await web.listen();
    const api = await env.login('admin');
    const samples = (await fixtures()).filter((fixture) => !fixture.invalid);
    samples.push(
      {
        name: 'rotated.pdf',
        data: pdf([['First page.'], [questions['rotated.pdf'][0]]], {
          rotation: 90,
        }),
        facts: ['First page.'],
      },
      { name: 'scan.pdf', data: pdf([[]], { raster: true }), facts: [] },
    );

    const chrome = await playwright.chromium.launch({
      channel: 'chrome',
      headless: true,
    });
    try {
      const admin = await loginBrowser(chrome, base, env.password, 'admin');
      for (const fixture of samples) {
        console.log('Checking ' + fixture.name);
        const id = await upload(admin, base, fixture);
        await publish(admin, base, env, api, id, fixture);
        for (const name of browsers) {
          const engine =
            name === 'chrome' ? chrome : await playwright[name].launch();
          try {
            const member = await loginBrowser(
              engine,
              base,
              env.password,
              'reader',
            );
            await assertCitation(member, base, id, fixture);
            console.log(name + ' citation verified for ' + fixture.name);
            evidence.push({
              browser: name,
              document: fixture.name,
              citation: true,
              originalBytes: true,
            });
            await member.context().close();
          } finally {
            if (name !== 'chrome') await engine.close();
          }
        }
        if (fixture.name === 'notes.txt') {
          await recovery(admin, base, env, id, questions[fixture.name][0]);
          evidence.push({
            browser: 'chrome',
            searchTimeoutRetry: true,
            answerTimeoutRetry: true,
            indexInProgressFailureRetry: true,
          });
        }
        await api('DELETE', '/documents/' + id, undefined, 204);
      }
    } finally {
      await chrome.close();
    }
    const stats = await env.command('stats');
    assert.equal(stats.outboundFetches, 0);
    await writeFile(
      path.join(output, 'browser-report.json'),
      JSON.stringify(
        {
          evidence,
          outboundFetches: stats.outboundFetches,
        },
        null,
        2,
      ) + '\n',
    );
  } finally {
    await cleanupAll([() => web?.close(), () => env.close()]);
  }
}

if (require.main === module) {
  const [output, ...browsers] = process.argv.slice(2);
  run(
    path.resolve(output),
    browsers.length ? browsers : ['chrome', 'webkit'],
  ).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
