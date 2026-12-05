import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { expect, it, vi } from 'vitest';
import { AnswerRequestBudgetService } from './answer-request-budget.service';

it('admits only requests for which PostgreSQL reserves a slot', async () => {
  const query = vi
    .fn()
    .mockResolvedValueOnce([{ requests: 1 }])
    .mockResolvedValueOnce([]);
  const budget = new AnswerRequestBudgetService(
    { query } as unknown as DataSource,
    new ConfigService({ ANSWER_DAILY_REQUESTS_PER_USER: '1' }),
  );
  await expect(budget.reserve('user')).resolves.toBeUndefined();
  await expect(budget.reserve('user')).rejects.toMatchObject({
    status: 429,
    response: { code: 'ANSWER_DAILY_LIMIT' },
  });
  expect(query).toHaveBeenLastCalledWith(
    expect.stringContaining('ON CONFLICT'),
    ['user', 1],
  );
});
