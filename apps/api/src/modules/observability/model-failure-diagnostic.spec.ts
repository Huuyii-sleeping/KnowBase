import { describe, expect, it } from 'vitest';
import { readModelFailureDiagnostic } from './model-failure-diagnostic';

describe('allowlisted model failure evidence', () => {
  it('validates the same snapshot it serializes even when SDK properties are getters', () => {
    let names = 0,
      codes = 0,
      statuses = 0;
    const error = {
      get name() {
        return names++ === 0 ? 'TypeError' : 'private-url';
      },
      get code() {
        return codes++ === 0 ? 'ECONNRESET' : 'secret-key';
      },
      get status() {
        return statuses++ === 0 ? 503 : 'private-body';
      },
    };
    expect(readModelFailureDiagnostic(error, 'fetch')).toEqual({
      phase: 'fetch',
      names: ['TypeError'],
      codes: ['ECONNRESET'],
      httpStatus: 503,
    });
    expect([names, codes, statuses]).toEqual([1, 1, 1]);
  });

  it('retains transport causes and HTTP status without copying private fields', () => {
    const result = readModelFailureDiagnostic(
      {
        name: 'TypeError',
        message: 'secret-key private-url document-body',
        status: 503,
        headers: { authorization: 'secret-key' },
        cause: { name: 'ConnectTimeoutError', code: 'UND_ERR_CONNECT_TIMEOUT' },
      },
      'fetch',
    );
    expect(result).toEqual({
      phase: 'fetch',
      names: ['TypeError', 'ConnectTimeoutError'],
      codes: ['UND_ERR_CONNECT_TIMEOUT'],
      httpStatus: 503,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /secret|private|document|authorization/,
    );
  });

  it('bounds cyclic and deep cause chains and rejects unknown values', () => {
    const cycle: any = {
      name: 'private-url',
      code: 'secret-key',
      status: '503',
    };
    cycle.cause = cycle;
    expect(readModelFailureDiagnostic(cycle, 'invoke')).toEqual({
      phase: 'invoke',
      names: ['other'],
      codes: [],
    });
    let error: unknown = { name: 'SocketError', code: 'UND_ERR_SOCKET' };
    for (let i = 0; i < 8; i++) error = { cause: error };
    expect(readModelFailureDiagnostic(error, 'fetch')).toEqual({
      phase: 'fetch',
      names: ['other', 'other', 'other', 'other'],
      codes: [],
    });
    for (const value of [null, 'private text', 42])
      expect(readModelFailureDiagnostic(value, 'invoke')).toEqual({
        phase: 'invoke',
        names: [],
        codes: [],
      });
    for (const status of [200, 399, 600, 503.5, Infinity])
      expect(
        readModelFailureDiagnostic({ status }, 'invoke'),
      ).not.toHaveProperty('httpStatus');
  });
});
