import { print, type ExecutionResult } from "graphql";
import { createClient } from "graphql-sse";

import { VaultLiveDocument, type VaultLiveSubscription } from "./generated/graphql";
import type { Revision } from "./invalidation";
import { reconnectDelay } from "./reconnection";
import type { StreamSink } from "./shared-stream";

export type LiveResult = ExecutionResult<VaultLiveSubscription>;
export type LiveSourceOptions = {
  authHeaders: () => Record<string, string>;
  fetch?: typeof fetch;
  sseRetry?: (retries: number) => Promise<void>;
};

/** Exactly one POST SSE, with the durable cursor rebuilt on every reconnect. */
export function connectLiveSource(
  options: LiveSourceOptions,
  initial: Revision,
  sink: StreamSink<LiveResult>,
) {
  let cursor = initial;
  let active = true;
  const request = { query: print(VaultLiveDocument), operationName: "VaultLive" };
  const stream = createClient({
    url: "/api/graphql/stream",
    singleConnection: false,
    credentials: "same-origin",
    headers: options.authHeaders,
    retryAttempts: 5,
    retry:
      options.sseRetry ??
      ((attempt) => new Promise((resolve) => setTimeout(resolve, reconnectDelay(attempt)))),
    on: {
      connecting: (reconnecting) => {
        if (active && reconnecting) sink.disconnected();
      },
    },
    fetchFn: async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await (options.fetch ?? fetch)(input, {
        ...init,
        body: JSON.stringify({ ...request, variables: { epoch: cursor.epoch, since: cursor.seq } }),
      });
      // Permanent access/validation/server errors must not enter a network loop.
      if (response.status >= 400 && ![502, 503, 504].includes(response.status)) {
        const code =
          response.status === 429
            ? "RATE_LIMITED"
            : response.status === 401
              ? "UNAUTHENTICATED"
              : response.status === 403 || response.status === 428
                ? "FORBIDDEN"
                : response.status >= 500
                  ? "INTERNAL_SERVER_ERROR"
                  : "BAD_REQUEST";
        return new Response(
          `event: next\ndata: ${JSON.stringify({ errors: [{ message: "Live stream request failed", extensions: { code } }] })}\n\nevent: complete\ndata: {}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return response;
    },
  });
  const unsubscribe = stream.subscribe<VaultLiveSubscription>(
    { ...request, variables: { epoch: cursor.epoch, since: cursor.seq } },
    {
      next(result) {
        if (!active) return;
        const revision = result.data?.vaultLive.changes;
        if (revision) cursor = { epoch: revision.epoch, seq: revision.seq };
        sink.next({ data: result.data, errors: result.errors });
      },
      error: (error) => {
        if (active) sink.error(error);
      },
      complete: () => {
        if (active) sink.complete();
      },
    },
  );
  return () => {
    active = false;
    unsubscribe();
    stream.dispose();
  };
}
