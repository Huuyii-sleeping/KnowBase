// Keep transport evidence before an SDK replaces it with a generic timeout.
// Never serialize provider messages, URLs, headers or arbitrary error fields.
const names = new Set([
  'Error',
  'TypeError',
  'TimeoutError',
  'AbortError',
  'APIConnectionError',
  'APIConnectionTimeoutError',
  'APIUserAbortError',
  'ConnectTimeoutError',
  'HeadersTimeoutError',
  'BodyTimeoutError',
  'SocketError',
  'AnswerFailure',
]);
const codes = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_ABORTED',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
]);

export interface ModelFailureDiagnostic {
  phase: 'fetch' | 'invoke';
  names: string[];
  codes: string[];
  httpStatus?: number;
  deadline?: 'model' | 'answer' | 'caller';
}

export function readModelFailureDiagnostic(
  error: unknown,
  phase: ModelFailureDiagnostic['phase'],
): ModelFailureDiagnostic {
  const result: ModelFailureDiagnostic = { phase, names: [], codes: [] };
  const seen = new Set<object>();
  let current = error;
  for (
    let depth = 0;
    depth < 4 && current && typeof current === 'object';
    depth++
  ) {
    if (seen.has(current)) break;
    seen.add(current);
    const item = current as Record<string, unknown>;
    const name = item.name;
    const code = item.code;
    const status = item.status;
    result.names.push(
      typeof name === 'string' && names.has(name) ? name : 'other',
    );
    if (typeof code === 'string' && codes.has(code)) result.codes.push(code);
    if (
      typeof status === 'number' &&
      Number.isInteger(status) &&
      status >= 400 &&
      status <= 599
    )
      result.httpStatus ??= status;
    current = item.cause;
  }
  return result;
}
