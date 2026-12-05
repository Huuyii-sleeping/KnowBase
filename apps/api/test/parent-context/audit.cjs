const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  apiRequire,
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
async function audit(output) {
  const files = execFileSync('rg', ['--files', 'docs'], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter((p) => p.endsWith('.md'));
  files.push('README.md');
  const chunker = new (load(
    'pipeline/chunk/markdown-chunker.service.js',
  ).MarkdownChunkerService)(
    new (apiRequire('@nestjs/config').ConfigService)({}),
  );
  const { parentSections } = load('pipeline/chunk/parent-sections.js');
  const rows = [];
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8');
    const chunks = await chunker.splitStructured(text);
    const parents = [
      ...new Map(
        parentSections(file, 'audit', text, chunks)
          .filter(Boolean)
          .map((p) => [p.id, p]),
      ).values(),
    ];
    rows.push({
      file,
      chunks: chunks.length,
      parents: parents.length,
      maximumChildren: Math.max(
        0,
        ...parents.map((p) => p.lastChunk - p.firstChunk + 1),
      ),
      oversized: parents
        .filter((p) => p.lastChunk - p.firstChunk >= 10)
        .map((p) => ({
          headingPath: p.headingPath,
          children: p.lastChunk - p.firstChunk + 1,
        })),
    });
  }
  const report = {
    schema: 'm5-repository-parent-audit-v1',
    strategy: chunker.strategy,
    modelCalls: 0,
    documents: rows.length,
    oversizedDocuments: rows.filter((r) => r.oversized.length).length,
    scope:
      'Actual repository Markdown structure audit only; not all user business documents or cross-page semantic continuity.',
    rows,
  };
  await fs.mkdir(output, { recursive: false });
  await fs.writeFile(
    path.join(output, 'report.json'),
    JSON.stringify(report, null, 2),
  );
  return report;
}
if (require.main === module)
  audit(process.argv[2])
    .then((r) =>
      console.log(
        JSON.stringify({
          documents: r.documents,
          oversizedDocuments: r.oversizedDocuments,
        }),
      ),
    )
    .catch(() => {
      console.error('Repository structure audit failed');
      process.exitCode = 1;
    });
module.exports = { audit };
