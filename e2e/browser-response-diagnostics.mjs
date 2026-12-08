// Classify only Chromium's unavailable-body diagnostic for a discarded request.
// The caller records HTTP status before reading the body; actual HTTP, GraphQL,
// malformed JSON and unexpected live-document transport failures must still fail
// the gate. Only requests predating a test-owned stop can have an expected truncation.
export function isDiscardedResponseBody(error, { documentChanged, serverInterrupted, requestFailure }) {
  return (
    /Protocol error \(Network\.getResponseBody\): No data found for resource with given identifier/.test(
      error.message,
    ) &&
    (documentChanged ||
      requestFailure === "net::ERR_ABORTED" ||
      (serverInterrupted === true && requestFailure === "net::ERR_INCOMPLETE_CHUNKED_ENCODING"))
  );
}
