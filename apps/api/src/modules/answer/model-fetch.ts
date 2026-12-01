import {
  beginModelFetchObservation,
  captureModelFailure,
} from '../observability/model-call-telemetry';

// Delegate the original request and response unchanged. The SDK may discard
// fetch's cause when it normalizes a connection timeout.
export const fetchWithModelDiagnostics: typeof fetch = async (...args) => {
  const headersReceived = beginModelFetchObservation();
  try {
    const response = await globalThis.fetch(...args);
    headersReceived();
    return response;
  } catch (error) {
    captureModelFailure(error, 'fetch');
    throw error;
  }
};
