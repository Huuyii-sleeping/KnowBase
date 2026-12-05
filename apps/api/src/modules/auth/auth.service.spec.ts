import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import { legacyAdminPasswordHash } from '../common/auth/legacy-admin';
import { AuthService } from './auth.service';

describe('AuthService', () => {
  const authUser = {
    id: 'user-1',
    username: 'member',
    displayName: 'Member',
    role: 'MEMBER',
    team: 'platform',
  };
  const windowStart = new Date('2026-12-05T00:00:00Z');

  function loginProtection() {
    return {
      reserve: vi.fn().mockResolvedValue(windowStart),
      release: vi.fn().mockResolvedValue(undefined),
    };
  }

  it('verifies credentials and issues a token with the public user projection', async () => {
    const users = {
      findByUsername: vi.fn().mockResolvedValue({
        ...authUser,
        passwordHash:
          '$2b$10$lf0QzUcRA5fPq0rHmhqSQexG6pIOTzet/QBEBcR43Nv4K4lRxUc7.',
      }),
      toAuthUser: vi.fn().mockReturnValue(authUser),
    };
    const jwt = { signAsync: vi.fn().mockResolvedValue('signed-token') };
    const protection = loginProtection();
    const service = new AuthService(
      users as any,
      jwt as any,
      protection as any,
    );

    const result = await service.login({
      username: ' member ',
      password: 'knowbase-admin',
    });

    expect(users.findByUsername).toHaveBeenCalledWith('member');
    expect(protection.reserve).toHaveBeenCalledWith('user-1');
    expect(protection.release).toHaveBeenCalledWith('user-1', windowStart);
    expect(jwt.signAsync).toHaveBeenCalledWith({ sub: 'user-1' });
    expect(result).toEqual({ accessToken: 'signed-token', user: authUser });
  });

  it('rejects an administrator with the historical password hash', async () => {
    const users = {
      findByUsername: vi.fn().mockResolvedValue({
        ...authUser,
        role: 'ADMIN',
        passwordHash: legacyAdminPasswordHash,
      }),
    };
    const jwt = { signAsync: vi.fn() };
    const service = new AuthService(
      users as any,
      jwt as any,
      loginProtection() as any,
    );

    await expect(
      service.login({ username: 'admin', password: 'knowbase-admin' }),
    ).rejects.toThrow(UnauthorizedException);
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('rejects unknown users without reserving an account attempt', async () => {
    const users = {
      findByUsername: vi.fn().mockResolvedValue(null),
      toAuthUser: vi.fn(),
    };
    const jwt = { signAsync: vi.fn() };
    const protection = loginProtection();
    const service = new AuthService(
      users as any,
      jwt as any,
      protection as any,
    );

    await expect(
      service.login({ username: 'missing', password: 'secret' }),
    ).rejects.toThrow(UnauthorizedException);
    expect(protection.reserve).not.toHaveBeenCalled();
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('keeps failed attempts and rejects further login after the budget is exhausted', async () => {
    const users = {
      findByUsername: vi.fn().mockResolvedValue({
        ...authUser,
        passwordHash: legacyAdminPasswordHash,
      }),
    };
    const jwt = { signAsync: vi.fn() };
    const protection = loginProtection();
    const service = new AuthService(
      users as any,
      jwt as any,
      protection as any,
    );
    const login = () =>
      service.login({ username: 'member', password: 'incorrect fixture' });
    await expect(login()).rejects.toThrow(UnauthorizedException);
    expect(protection.release).not.toHaveBeenCalled();
    protection.reserve.mockRejectedValueOnce({ status: 429 });
    await expect(login()).rejects.toMatchObject({ status: 429 });
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });
});
