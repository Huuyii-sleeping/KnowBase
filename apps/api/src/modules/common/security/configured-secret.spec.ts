import { ConfigService } from '@nestjs/config';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { configuredSecret } from './configured-secret';

it('reads mounted credentials and reports an inaccessible file without printing its path', () => {
  const directory = mkdtempSync(join(tmpdir(), 'knowbase-secret-'));
  try {
    const file = join(directory, 'credential');
    writeFileSync(file, 'fixture-value\n');
    const config = new ConfigService({ KEY: 'inline', KEY_FILE: file });
    expect(configuredSecret(config, 'KEY')).toBe('fixture-value');
    expect(configuredSecret(new ConfigService({ KEY: 'inline' }), 'KEY')).toBe(
      'inline',
    );
    rmSync(file);
    expect(() => configuredSecret(config, 'KEY')).toThrow(
      'Cannot read KEY_FILE',
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
