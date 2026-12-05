import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'node:fs';

export function configuredSecret(config: ConfigService, key: string): string {
  const file = config.get<string>(key + '_FILE');
  if (!file) return config.getOrThrow<string>(key);
  try {
    return readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  } catch {
    throw new Error('Cannot read ' + key + '_FILE');
  }
}
