function modelFailure(error) {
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
