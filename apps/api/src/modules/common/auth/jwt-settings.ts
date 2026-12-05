import { ConfigService } from '@nestjs/config';
import { configuredSecret } from '../security/configured-secret';

export function jwtSecret(config: ConfigService): string {
  const secret = configuredSecret(config, 'JWT_SECRET').trim();
  if (
    Buffer.byteLength(secret) < 32 ||
    /change[-_ ]?(this|me)|placeholder/i.test(secret)
  )
    throw new Error(
      'JWT_SECRET must be a randomly generated secret of at least 32 bytes',
    );
  return secret;
}
