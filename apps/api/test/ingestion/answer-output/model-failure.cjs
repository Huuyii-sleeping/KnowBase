function modelFailure(error) {
  // The OpenAI SDK wraps a fetch rejection in APIConnectionError.cause.
  for (
    let cause = error, depth = 0;
    cause && depth < 4;
    cause = cause.cause, depth++
  ) {
    if (cause.code === 'EVALUATION_STOPPED')
      return {
        error: 'evaluation-request-not-sent',
        blocked: true,
        stopReason: cause.reason,
      };
  }
  // Provider messages can contain URLs or credentials. Retain only HTTP status.
  const status = error?.status;
  const httpStatus =
    Number.isInteger(status) && status >= 400 && status <= 599
      ? status
      : null;
  return {
    error: 'model-or-generation-failed',
    ...(httpStatus === null ? {} : { httpStatus }),
    blocked: [401, 402, 403, 429].includes(httpStatus),
  };
}
module.exports = { modelFailure };
