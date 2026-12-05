const { readFileSync } = require('node:fs');
const { Client } = require('pg');
const { hash } = require('bcryptjs');

const legacyHash =
  '$2b$10$lf0QzUcRA5fPq0rHmhqSQexG6pIOTzet/QBEBcR43Nv4K4lRxUc7.';

async function saveAdministrator(client, username, passwordHash) {
  await client.query('BEGIN');
  try {
    // Serialize concurrent first-run commands before checking for an administrator.
    await client.query('LOCK TABLE kh_user IN SHARE ROW EXCLUSIVE MODE');
    const rotated = await client.query(
      "UPDATE kh_user SET password_hash = $1, updated_at = NOW() WHERE username = $2 AND role = 'ADMIN' AND password_hash = $3",
      [passwordHash, username, legacyHash],
    );
    if (!rotated.rowCount) {
      const existing = await client.query(
        "SELECT 1 FROM kh_user WHERE role = 'ADMIN' AND active LIMIT 1",
      );
      if (existing.rowCount)
        throw new Error('An active administrator already exists');
      await client.query(
        "INSERT INTO kh_user (username, display_name, password_hash, role) VALUES ($1, $1, $2, 'ADMIN')",
        [username, passwordHash],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  try {
    process.loadEnvFile();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const username = process.env.KNOWBASE_ADMIN_USERNAME?.trim() || 'admin';
  const password = (
    process.env.KNOWBASE_ADMIN_PASSWORD ||
    (process.env.KNOWBASE_ADMIN_PASSWORD_FILE
      ? readFileSync(process.env.KNOWBASE_ADMIN_PASSWORD_FILE, 'utf8')
      : '')
  ).replace(/\r?\n$/, '');
  if (
    username.length > 128 ||
    Buffer.byteLength(password) < 16 ||
    Buffer.byteLength(password) > 72
  )
    throw new Error('Set an administrator password of 16 to 72 UTF-8 bytes');
  const client = new Client({
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT || 5432),
    database: process.env.POSTGRES_DB,
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD_FILE
      ? readFileSync(process.env.POSTGRES_PASSWORD_FILE, 'utf8').replace(/\r?\n$/, '')
      : process.env.POSTGRES_PASSWORD,
  });
  await client.connect();
  try {
    await saveAdministrator(client, username, await hash(password, 12));
    console.log('Administrator initialized.');
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      error.severity
        ? 'Administrator database operation failed (' + error.code + ')'
        : error.message,
    );
    process.exitCode = 1;
  });
}

module.exports = { saveAdministrator };
