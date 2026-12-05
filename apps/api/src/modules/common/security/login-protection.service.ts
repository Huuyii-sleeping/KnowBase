import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

const accountLimit = 10;

@Injectable()
export class LoginProtectionService {
  constructor(private readonly database: DataSource) {}

  async reserve(userId: string): Promise<Date> {
    const rows: Array<{ window_start: Date }> = await this.database.query(
      'INSERT INTO kh_login_attempt_budget AS budget (user_id, window_start, attempts) ' +
        "VALUES ($1, date_bin(INTERVAL '15 minutes', statement_timestamp(), TIMESTAMPTZ '2000-01-01 UTC'), 1) " +
        'ON CONFLICT (user_id) DO UPDATE SET window_start = EXCLUDED.window_start, ' +
        'attempts = CASE WHEN budget.window_start = EXCLUDED.window_start THEN budget.attempts + 1 ELSE 1 END ' +
        'WHERE budget.window_start < EXCLUDED.window_start OR ' +
        '(budget.window_start = EXCLUDED.window_start AND budget.attempts < $2) RETURNING window_start',
      [userId, accountLimit],
    );
    if (!rows.length)
      throw new HttpException(
        {
          code: 'LOGIN_RATE_LIMITED',
          message: 'Too many login attempts. Try again later.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    return rows[0].window_start;
  }

  async release(userId: string, windowStart: Date): Promise<void> {
    await this.database.query(
      'UPDATE kh_login_attempt_budget SET attempts = attempts - 1 WHERE user_id = $1 AND window_start = $2 AND attempts > 0',
      [userId, windowStart],
    );
  }
}
