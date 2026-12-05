import { DataSource } from 'typeorm';
import { expect, it, vi } from 'vitest';
import { LoginProtectionService } from './login-protection.service';

it('reserves attempts and refunds successful attempts within the original window', async () => {
  const windowStart = new Date('2026-12-04T00:00:00Z');
  const query = vi
    .fn()
    .mockResolvedValueOnce([{ window_start: windowStart }])
    .mockResolvedValueOnce([]);
  const protection = new LoginProtectionService({
    query,
  } as unknown as DataSource);
  await expect(protection.reserve('user-id')).resolves.toEqual(windowStart);
  await protection.release('user-id', windowStart);
  expect(query).toHaveBeenLastCalledWith(
    expect.stringContaining('window_start = $2'),
    ['user-id', windowStart],
  );
  query.mockResolvedValueOnce([]);
  await expect(protection.reserve('user-id')).rejects.toMatchObject({
    status: 429,
  });
});
