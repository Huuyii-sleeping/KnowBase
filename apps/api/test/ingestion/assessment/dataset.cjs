const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { localFile, digest } = require('../protocol/validate.cjs');
const { verifyWorkingInputs } = require('../protocol-history/verify.cjs');
const root = path.resolve(__dirname, '../../../../..');
const directory = path.join(root, 'benchmarks/ingestion-acceptance-v1');

async function dataset() {
  const dependencySnapshot = await verifyWorkingInputs();
  const json = async (file) => JSON.parse(await localFile(directory, file));
  const corpus = await json('corpus.json');
  const documents = await Promise.all(
    corpus.documents.map(async (doc) => {
      const bytes = await localFile(directory, doc.file);
      return {
        ...doc,
        bytes,
        body: bytes.toString('utf8'),
        sha256: digest(bytes),
      };
    }),
  );
  return {
    dependencySnapshot,
    documents,
    questions: (await json('questions.json')).cases,
    protocol: await json('protocol.json'),
    identity: {
      inventorySha256: (await json('freeze.json')).inventorySha256,
      protocolSha256: digest(
        await readFile(path.join(directory, 'protocol.json')),
      ),
    },
  };
}
module.exports = { dataset, root };
