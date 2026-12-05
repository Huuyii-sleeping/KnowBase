import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { integerOption } from '../ingestion/numeric-option';

@Injectable()
export class AnswerRequestBudgetService {
  private readonly dailyLimit: number;

  constructor(
    private readonly database: DataSource,
    config: ConfigService,
  ) {
    this.dailyLimit = integerOption(
      config,
      'ANSWER_DAILY_REQUESTS_PER_USER',
      120,
    );
  }

  async reserve(userId: string): Promise<void> {
    const rows: Array<{ requests: number }> = await this.database.query(
      'INSERT INTO kh_answer_request_budget AS budget (user_id, window_day, requests) ' +
        "VALUES ($1, (statement_timestamp() AT TIME ZONE 'UTC')::date, 1) " +
        'ON CONFLICT (user_id) DO UPDATE SET window_day = EXCLUDED.window_day, ' +
        'requests = CASE WHEN budget.window_day = EXCLUDED.window_day THEN budget.requests + 1 ELSE 1 END ' +
        'WHERE budget.window_day < EXCLUDED.window_day OR ' +
        '(budget.window_day = EXCLUDED.window_day AND budget.requests < $2) RETURNING requests',
      [userId, this.dailyLimit],
    );
    if (!rows.length)
      throw new HttpException(
        {
          code: 'ANSWER_DAILY_LIMIT',
          message: 'Daily answer request quota reached',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
  }
}
