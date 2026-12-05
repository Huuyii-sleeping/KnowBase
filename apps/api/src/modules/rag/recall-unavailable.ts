import { ServiceUnavailableException } from '@nestjs/common';

const code = 'RETRIEVAL_UNAVAILABLE';

export class RecallUnavailable extends ServiceUnavailableException {
  readonly code = code;

  constructor(cause?: unknown) {
    super(
      {
        statusCode: 503,
        code,
        message: 'Search dependencies temporarily unavailable',
      },
      { cause },
    );
  }

  static async fromDependency<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (cause) {
      throw new RecallUnavailable(cause);
    }
  }
}
