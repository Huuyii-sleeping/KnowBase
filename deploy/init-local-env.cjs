const { randomBytes } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const secret = () => randomBytes(32).toString('hex');
const root = resolve(__dirname, '..');

function createLocalSettings() {
  const compose = Object.fromEntries(
    [
      'POSTGRES_PASSWORD',
      'MONGO_PASSWORD',
      'RUSTFS_ACCESS_KEY',
      'RUSTFS_SECRET_KEY',
      'RABBITMQ_PASSWORD',
      'ELASTIC_PASSWORD',
      'NEO4J_PASSWORD',
      'LANGFUSE_POSTGRES_PASSWORD',
      'LANGFUSE_SALT',
      'LANGFUSE_ENCRYPTION_KEY',
      'LANGFUSE_NEXTAUTH_SECRET',
      'LANGFUSE_CLICKHOUSE_PASSWORD',
      'LANGFUSE_REDIS_PASSWORD',
      'LANGFUSE_MINIO_USER',
      'LANGFUSE_MINIO_PASSWORD',
      'LANGFUSE_PUBLIC_KEY',
      'LANGFUSE_SECRET_KEY',
      'LANGFUSE_ADMIN_PASSWORD',
    ].map((key) => ['KB_' + key, secret()]),
  );
  const api = {
    JWT_SECRET: secret(),
    POSTGRES_PASSWORD: compose.KB_POSTGRES_PASSWORD,
    MONGODB_URI:
      'mongodb://knowbase:' +
      compose.KB_MONGO_PASSWORD +
      '@127.0.0.1:17017/knowbase?authSource=admin',
    RUSTFS_ACCESS_KEY: compose.KB_RUSTFS_ACCESS_KEY,
    RUSTFS_SECRET_KEY: compose.KB_RUSTFS_SECRET_KEY,
    RABBITMQ_URL:
      'amqp://knowbase:' + compose.KB_RABBITMQ_PASSWORD + '@127.0.0.1:15672',
    ELASTICSEARCH_PASSWORD: compose.KB_ELASTIC_PASSWORD,
    NEO4J_PASSWORD: compose.KB_NEO4J_PASSWORD,
    LANGFUSE_PUBLIC_KEY: 'pk-lf-' + compose.KB_LANGFUSE_PUBLIC_KEY,
    LANGFUSE_SECRET_KEY: 'sk-lf-' + compose.KB_LANGFUSE_SECRET_KEY,
  };
  return { compose, api };
}

if (require.main === module) {
  try {
    const { compose, api } = createLocalSettings();
    const composeFile = resolve(
      process.env.KNOWBASE_COMPOSE_ENV_FILE || join(root, '.env'),
    );
    const composeOnly = process.argv[2] === '--compose-only';
    const apiFile = join(root, 'apps/api/.env');

    writeFileSync(
      composeFile,
      Object.entries(compose)
        .map(([key, value]) => key + '=' + value)
        .join('\n') + '\n',
      {
        mode: 0o600,
        flag: 'wx',
      },
    );
    if (!composeOnly) {
      const template = readFileSync(join(root, '.env.example'), 'utf8');
      try {
        writeFileSync(
          apiFile,
          template.replace(/^([A-Z_]+)=.*$/gm, (line, key) =>
            Object.hasOwn(api, key) ? key + '=' + api[key] : line,
          ),
          { mode: 0o600, flag: 'wx' },
        );
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        console.log(
          'Existing apps/api/.env retained. See README for upgrading an existing installation.',
        );
      }
    }
    console.log('Created Compose environment file.');
  } catch (error) {
    console.error(
      error.code === 'EEXIST'
        ? 'Compose environment file already exists.'
        : error.message,
    );
    process.exitCode = 1;
  }
}

module.exports = { createLocalSettings };
