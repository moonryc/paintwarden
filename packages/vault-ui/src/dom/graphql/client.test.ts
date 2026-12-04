import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { ApolloClient, ApolloLink, InMemoryCache } from "@apollo/client";
import { ServerError, CombinedGraphQLErrors } from "@apollo/client/errors";
import { i18n, translateServerError } from "@paintwarden/i18n/runtime";

import { createVaultStore } from "../store/vault-store";

import {
  createVaultGraphQLClient,
  createVaultSSELink,
  isVaultConnectionLost,
  isVaultRateLimited,
  type VaultGraphQLError,
} from "./client";
import {
  LibraryPageDocument,
  PluginInstallProgressDocument,
  VaultChangesDocument,
  type VaultChangesSubscription,
} from "./generated/graphql";
import { readLibraryWindow } from "./library-loader";

function page(name = "Paint", seq = 1, hasNextPage = false) {
  return {
    library: {
      __typename: "PaintConnection",
      nodes: [
        {
          __typename: "Paint",
          id: name,
          brand: "Brand",
          range: "Range",
          name,
          colorHex: "#ffffff",
          type: "acrylic",
          discontinued: false,
          inventory: null,
        },
      ],
      pageInfo: { __typename: "PageInfo", hasNextPage, endCursor: `cursor-${name}-${seq}` },
      revision: { __typename: "VaultRevision", epoch: "vault", seq: String(seq) },
    },
  };
}
const json = (data: unknown) =>
  new Response(JSON.stringify({ data }), {
    headers: { "content-type": "application/json" },
  });
const body = (init?: RequestInit) =>
  JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
    operationName: string;
    variables: { first?: number; after?: string | null; epoch?: string; since?: string };
  };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

void test("HTTP auth is evaluated per operation and each client starts with an isolated cache", async () => {
  let token = "first";
  const headers: Headers[] = [];
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({ authorization: token }),
    fetch: async (url, init) => {
      assert.equal(url, "/api/graphql");
      assert.equal(init?.credentials, "same-origin");
      assert.deepEqual(
        Object.keys(body(init)).sort(),
        ["operationName", "query", "variables"],
        "HTTP payload obeys the server allowlist; Apollo telemetry extensions are disabled",
      );
      headers.push(new Headers(init?.headers));
      return json(page(token));
    },
  });
  await scope.client.query({ query: LibraryPageDocument });
  token = "second";
  await scope.client.query({ query: LibraryPageDocument });
  assert.deepEqual(
    headers.map((entry) => entry.get("authorization")),
    ["first", "second"],
  );
  const other = createVaultGraphQLClient({ authHeaders: () => ({}) });
  assert.deepEqual(other.client.cache.extract(), {});
  scope.dispose();
  assert.deepEqual(scope.client.cache.extract(), {});
  other.dispose();
});

void test("disposing a scope cancels old requests; a late server result cannot restore its cache", async () => {
  const response = deferred<Response>();
  const started = deferred<void>();
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    fetch: () => {
      started.resolve();
      return response.promise;
    },
  });
  const pending = scope.client.query({ query: LibraryPageDocument }).catch(() => undefined);
  await started.promise;
  scope.dispose();
  response.resolve(json(page("old-account")));
  await pending;
  assert.deepEqual(scope.client.cache.extract(), {});
});

void test("cookie-only logout advances the auth generation even with an already-empty bearer token", () => {
  const store = createVaultStore();
  assert.equal(store.getState().token, "");
  store.getState().setToken("");
  assert.equal(store.getState().authGeneration, 1);
  store.getState().setToken("new-account");
  assert.equal(store.getState().authGeneration, 2);
});

void test("HTTP access denial immediately clears cached account data", async () => {
  let denied = false;
  const errors: VaultGraphQLError[] = [];
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    onError: (error) => errors.push(error),
    fetch: async () =>
      denied ? new Response('{"error":"sign in"}', { status: 401 }) : json(page("private")),
  });
  await scope.client.query({ query: LibraryPageDocument });
  assert.notDeepEqual(scope.client.cache.extract(), {});
  denied = true;
  await scope.client.query({ query: LibraryPageDocument }).catch(() => undefined);
  assert.equal(errors[0]?.accessDenied, true);
  assert.deepEqual(scope.client.cache.extract(), {});
});

void test("refresh uses bounded pages and restarts the entire window after STALE_CURSOR", async () => {
  const requests: ReturnType<typeof body>["variables"][] = [];
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    fetch: async (_url, init) => {
      const request = body(init);
      requests.push(request.variables);
      if (requests.length === 1) return json(page("old", 1, true));
      if (requests.length === 2)
        return new Response(
          JSON.stringify({ errors: [{ message: "changed", extensions: { code: "STALE_CURSOR" } }] }),
          { headers: { "content-type": "application/json" } },
        );
      return json(page(request.variables.after ? "tail" : "head", 2, !request.variables.after));
    },
  });
  const result = await readLibraryWindow(scope.client, 2);
  assert.equal(result.library.nodes.length, 2);
  assert.equal(result.library.revision.seq, "2");
  assert.deepEqual(
    requests.map((entry) => entry.after),
    [null, "cursor-old-1", null, "cursor-head-2"],
  );
  assert.ok(requests.every((entry) => entry.first === 48));
  assert.deepEqual(scope.client.cache.extract(), {}, "window reads do not partially overwrite visible cache");
  scope.dispose();
});

void test("SSE uses POST and reconnects from the last delivered cursor; disposal aborts it", async () => {
  const first = deferred<void>();
  const second = deferred<void>();
  const aborted = deferred<void>();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const requests: ReturnType<typeof body>[] = [];
  const encoder = new TextEncoder();
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({ authorization: "session" }),
    sseRetry: async () => {},
    fetch: async (url, init) => {
      assert.equal(url, "/api/graphql/stream");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("authorization"), "session");
      requests.push(body(init));
      const connection = requests.length;
      const stream = new ReadableStream<Uint8Array>({
        start(current) {
          controller = current;
          current.enqueue(
            encoder.encode(
              `event: next\ndata: ${JSON.stringify({
                data: {
                  vaultLive: {
                    changes: {
                      epoch: "vault",
                      seq: requests.length === 1 ? "2147483648" : "2147483650",
                      reset: false,
                      families: [],
                    },
                    pluginInstallProgress: null,
                  },
                },
              })}\n\n`,
            ),
          );
          init?.signal?.addEventListener(
            "abort",
            () => {
              if (connection === 2) {
                current.close();
                aborted.resolve();
              }
            },
            { once: true },
          );
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const subscription = scope.client
    .subscribe({ query: VaultChangesDocument, variables: { epoch: "vault", since: "2147483647" } })
    .subscribe({
      next(result) {
        if (result.data?.vaultChanges.seq === "2147483648") first.resolve();
        if (result.data?.vaultChanges.seq === "2147483650") second.resolve();
      },
    });
  await first.promise;
  controller.error(new Error("network disconnected"));
  await second.promise;
  assert.equal(requests[0].operationName, "VaultLive");
  assert.equal(requests[1].operationName, "VaultLive");
  assert.equal(requests[0].variables.since, "2147483647");
  assert.equal(requests[1].variables.since, "2147483648");
  scope.dispose();
  await aborted.promise;
  subscription.unsubscribe();
});

void test("SSE access denial is reported once without retrying permanent auth errors", async () => {
  const reported = deferred<VaultGraphQLError>();
  let requests = 0;
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    onError: reported.resolve,
    sseRetry: async () => {},
    fetch: async () => {
      requests += 1;
      return new Response(null, { status: 401 });
    },
  });
  const subscription = scope.client
    .subscribe({ query: VaultChangesDocument, variables: { epoch: "vault", since: "0" } })
    .subscribe({ error: () => {} });
  const error = await reported.promise;
  assert.equal(error.accessDenied, true);
  assert.equal(requests, 1);
  assert.deepEqual(scope.client.cache.extract(), {});
  subscription.unsubscribe();
  scope.dispose();
});

void test("network and unknown transport failures expose localized generic text, not diagnostics", async () => {
  const previous = i18n.language;
  await i18n.changeLanguage("de");
  try {
    for (const cause of [
      new TypeError("Failed to fetch private-host"),
      "raw server diagnostic",
      Object.freeze(new Error("frozen diagnostic")),
    ]) {
      const errors: VaultGraphQLError[] = [];
      const scope = createVaultGraphQLClient({
        authHeaders: () => ({}),
        onError: (error) => errors.push(error),
        // Exercise the non-Error throw path too: network libraries may reject arbitrary values.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        fetch: () => Promise.reject(cause),
      });
      try {
        await assert.rejects(scope.client.query({ query: LibraryPageDocument }), (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message, i18n.t("errors:REQUEST_FAILED"));
          assert.equal(error.cause, cause, "retain diagnostic cause without mutating the transport error");
          if (cause instanceof Error) assert.notEqual(cause.message, error.message);
          return true;
        });
        assert.deepEqual(errors, [
          {
            message: i18n.t("errors:REQUEST_FAILED"),
            accessDenied: false,
            ...(cause instanceof TypeError ? { connectionLost: true } : {}),
          },
        ]);
      } finally {
        scope.dispose();
      }
    }
  } finally {
    await i18n.changeLanguage(previous);
  }
});

void test("HTTP server errors retain original class/status as cause with sanitized consumer text", async () => {
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    fetch: async () => new Response("private server diagnostic", { status: 500 }),
  });
  try {
    await assert.rejects(scope.client.query({ query: LibraryPageDocument }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(ServerError.is(error.cause));
      assert.equal(error.cause.statusCode, 500);
      assert.notEqual(error.cause.message, error.message);
      assert.equal(error.message, i18n.t("errors:REQUEST_FAILED"));
      return true;
    });
  } finally {
    scope.dispose();
  }
});

void test("all HTTP and GraphQL auth denial codes still dispose the scope", async () => {
  for (const denial of [401, 403, 428, "UNAUTHENTICATED", "FORBIDDEN"]) {
    const errors: VaultGraphQLError[] = [];
    let denied = false;
    const scope = createVaultGraphQLClient({
      authHeaders: () => ({}),
      onError: (error) => errors.push(error),
      fetch: async () =>
        !denied
          ? json(page("private"))
          : typeof denial === "number"
            ? new Response("private auth diagnostic", { status: denial })
            : Response.json({
                errors: [{ message: "private auth diagnostic", extensions: { code: denial } }],
              }),
    });
    await scope.client.query({ query: LibraryPageDocument });
    denied = true;
    await scope.client.query({ query: LibraryPageDocument }).catch(() => undefined);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].accessDenied, true, String(denial));
    assert.equal(errors[0].message, i18n.t("errors:UNAUTHENTICATED"));
    assert.deepEqual(scope.client.cache.extract(), {});
    scope.dispose();
  }
});

void test("GraphQL stable codes/parameters survive localization and legacy diagnostics are hidden", async () => {
  for (const extensions of [
    { code: "STALE_CURSOR" },
    { code: "BAD_USER_INPUT", errorCode: "INVALID_SELECTION", errorParameters: { value1: "paint" } },
    { code: "UNKNOWN_LEGACY_CODE" },
  ]) {
    const scope = createVaultGraphQLClient({
      authHeaders: () => ({}),
      fetch: async () => Response.json({ errors: [{ message: "private English diagnostic", extensions }] }),
    });
    try {
      await assert.rejects(scope.client.query({ query: LibraryPageDocument }), (error: unknown) => {
        assert.ok(CombinedGraphQLErrors.is(error));
        assert.equal(error.message, translateServerError({ extensions }));
        assert.deepEqual(error.errors[0].extensions, extensions);
        return true;
      });
    } finally {
      scope.dispose();
    }
  }
});

void test("SSE terminal network failures localize only after the existing retries finish", async () => {
  let requests = 0;
  let retries = 0;
  const reported = deferred<VaultGraphQLError>();
  const delivered = deferred<unknown>();
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    onError: reported.resolve,
    sseRetry: async () => {
      retries += 1;
    },
    fetch: async () => {
      requests += 1;
      throw new TypeError("Failed to fetch SSE private-host");
    },
  });
  const subscription = scope.client
    .subscribe({ query: VaultChangesDocument, variables: { epoch: "vault", since: "0" } })
    .subscribe({ next: (result) => delivered.resolve(result.error), error: delivered.resolve });
  try {
    const error = await delivered.promise;
    assert.ok(error instanceof Error);
    assert.equal(error.message, i18n.t("errors:REQUEST_FAILED"));
    assert.equal((await reported.promise).accessDenied, false);
    assert.equal(requests, 6);
    assert.equal(retries, 5);
  } finally {
    subscription.unsubscribe();
    scope.dispose();
  }
});

void test("HTTP 429 retains a specific localized retryable message and status without diagnostics", async () => {
  const errors: VaultGraphQLError[] = [];
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    onError: (error) => errors.push(error),
    fetch: async () => new Response("private limiter diagnostic", { status: 429 }),
  });
  try {
    await assert.rejects(scope.client.query({ query: LibraryPageDocument }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, i18n.t("errors:RATE_LIMITED"));
      assert.ok(ServerError.is(error.cause));
      assert.equal(error.cause.statusCode, 429);
      assert.equal(isVaultRateLimited(error), true);
      return true;
    });
    assert.deepEqual(errors, [{ message: i18n.t("errors:RATE_LIMITED"), accessDenied: false }]);
    assert.equal(isVaultRateLimited(new Error("offline")), false);
    assert.notEqual(scope.client.cache, null, "throttling never revokes access");
  } finally {
    scope.dispose();
  }
});

void test("GraphQL and SSE throttling retain RATE_LIMITED instead of generic failure", async () => {
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    fetch: async () => new Response("private limiter diagnostic", { status: 429 }),
  });
  const delivered = deferred<unknown>();
  const subscription = scope.client
    .subscribe({ query: VaultChangesDocument, variables: { epoch: "vault", since: "0" } })
    .subscribe({ next: (result) => delivered.resolve(result.error), error: delivered.resolve });
  try {
    const error = await delivered.promise;
    assert.ok(CombinedGraphQLErrors.is(error));
    assert.equal(error.message, i18n.t("errors:RATE_LIMITED"));
    assert.equal(isVaultRateLimited(error), true);
  } finally {
    subscription.unsubscribe();
    scope.dispose();
  }
});

void test("aborting superseded picker work rejects its caller without a shared error notification", async () => {
  const controller = new AbortController();
  const started = deferred<void>();
  const reported: VaultGraphQLError[] = [];
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    onError: (error) => reported.push(error),
    fetch: (_url, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Superseded search", "AbortError")),
          { once: true },
        );
        started.resolve();
      }),
  });
  try {
    const request = scope.client.query({
      query: LibraryPageDocument,
      context: { fetchOptions: { signal: controller.signal } },
    });
    const rejected = assert.rejects(request, (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(error.cause instanceof DOMException);
      assert.equal(error.cause.name, "AbortError");
      return true;
    });
    await started.promise;
    controller.abort();
    await rejected;
    assert.deepEqual(reported, []);
  } finally {
    scope.dispose();
  }
});

void test("only network errors and gateway outages enter connection recovery", async () => {
  for (const status of [400, 401, 403, 429, 500, 502, 503, 504]) {
    let disconnected = false;
    const scope = createVaultGraphQLClient({
      authHeaders: () => ({}),
      onDisconnect: () => {
        disconnected = true;
      },
      fetch: async () => new Response("gateway", { status }),
    });
    await assert.rejects(scope.client.query({ query: LibraryPageDocument }), (error: unknown) => {
      assert.equal(isVaultConnectionLost(error), [502, 503, 504].includes(status));
      return true;
    });
    assert.equal(disconnected, [502, 503, 504].includes(status));
    scope.dispose();
  }
  assert.equal(isVaultConnectionLost(new TypeError("Failed to fetch")), true);
  assert.equal(isVaultConnectionLost(new Error("validation failed")), false);
});

void test("errored Apollo observables refetch after the server recovers without replaying writes", async () => {
  let offline = true;
  let reads = 0;
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    fetch: async () => {
      reads++;
      if (offline) throw new TypeError("fetch failed");
      return json(page("recovered"));
    },
  });
  const failed = deferred<void>();
  const restored = deferred<void>();
  const observable = scope.client.watchQuery({ query: LibraryPageDocument, fetchPolicy: "no-cache" });
  const subscription = observable.subscribe({
    next: (result) => {
      if (result.error) failed.resolve();
      if (result.data?.library?.revision?.seq === "1") restored.resolve();
    },
    error: failed.resolve,
  });
  try {
    await failed.promise;
    offline = false;
    await Promise.allSettled(scope.client.refetchQueries({ include: "all" }).results);
    await restored.promise;
    assert.equal(reads, 2);
  } finally {
    subscription.unsubscribe();
    scope.dispose();
  }
});

void test("SSE genuine HTTP 500 stays an operation error, not an endlessly reconnecting gateway outage", async () => {
  let requests = 0;
  let disconnected = false;
  const delivered = deferred<unknown>();
  const scope = createVaultGraphQLClient({
    authHeaders: () => ({}),
    onDisconnect: () => {
      disconnected = true;
    },
    fetch: async () => {
      requests++;
      return new Response("private diagnostic", { status: 500 });
    },
  });
  const subscription = scope.client
    .subscribe({ query: VaultChangesDocument, variables: { epoch: "vault", since: "0" } })
    .subscribe({ next: (result) => delivered.resolve(result.error), error: delivered.resolve });
  try {
    const error = await delivered.promise;
    assert.ok(CombinedGraphQLErrors.is(error));
    assert.equal(isVaultConnectionLost(error), false);
    assert.equal(disconnected, false);
    assert.equal(requests, 1);
  } finally {
    subscription.unsubscribe();
    scope.dispose();
  }
});

function multiplexHarness(t: TestContext) {
  const streams: {
    controller: ReadableStreamDefaultController<Uint8Array>;
    signal?: AbortSignal | null;
    request: ReturnType<typeof body>;
  }[] = [];
  const catchups: {
    response: ReturnType<typeof deferred<Response>>;
    signal?: AbortSignal | null;
    request: ReturnType<typeof body>;
  }[] = [];
  const link = createVaultSSELink({
    authHeaders: () => ({ authorization: "session" }),
    sseRetry: () => Promise.reject(new Error("retry exhausted")),
    fetch: async (url, init) => {
      assert.equal(new Headers(init?.headers).get("authorization"), "session");
      assert.equal(init?.method, "POST");
      const request = body(init);
      if (url === "/api/graphql") {
        assert.equal(request.operationName, "VaultInvalidation");
        const response = deferred<Response>();
        catchups.push({ response, signal: init?.signal, request });
        return response.promise;
      }
      assert.equal(url, "/api/graphql/stream");
      assert.equal(request.operationName, "VaultLive");
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streams.push({ controller, signal: init?.signal, request });
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const client = new ApolloClient({ cache: new InMemoryCache(), link });
  t.after(() => {
    link.dispose();
    client.stop();
  });
  return {
    link,
    streams,
    catchups,
    changes(since = "0") {
      return ApolloLink.execute(
        link,
        { query: VaultChangesDocument, variables: { epoch: "vault", since } },
        { client },
      );
    },
    plugins() {
      return ApolloLink.execute(link, { query: PluginInstallProgressDocument }, { client });
    },
    emit(index: number, seq: string, progress: unknown = null) {
      const data = {
        vaultLive: {
          changes: { epoch: "vault", seq, reset: false, families: [] },
          pluginInstallProgress: progress,
        },
      };
      streams[index].controller.enqueue(
        new TextEncoder().encode(`event: next\ndata: ${JSON.stringify({ data })}\n\n`),
      );
    },
  };
}

async function flushLive() {
  // Fetch/SSE parsing spans promise and ReadableStream task queues.
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

const changeSequence = (result: ApolloLink.Result) =>
  (result.data as VaultChangesSubscription | null | undefined)?.vaultChanges.seq;

void test(
  "changes and plugin subscribers multiplex one source and late plugins get a snapshot",
  { timeout: 3000 },
  async (t) => {
    const h = multiplexHarness(t);
    const changes: (string | undefined)[] = [];
    const plugins: unknown[] = [];
    const first = h.changes().subscribe({ next: (result) => changes.push(changeSequence(result)) });
    const second = h.plugins().subscribe({ next: (result) => plugins.push(result.data) });
    await flushLive();
    assert.equal(h.streams.length, 1);
    const progress = { id: "install", stage: "DOWNLOADING", done: 1, total: 2, percent: 50 };
    h.emit(0, "1", progress);
    await flushLive();
    assert.deepEqual(changes, ["1"]);
    assert.deepEqual(plugins, [{ pluginInstallProgress: progress }]);
    const late: unknown[] = [];
    const third = h.plugins().subscribe({ next: (result) => late.push(result.data) });
    assert.deepEqual(late, [{ pluginInstallProgress: progress }]);
    assert.equal(h.streams.length, 1);
    assert.equal(h.catchups.length, 0);
    first.unsubscribe();
    second.unsubscribe();
    third.unsubscribe();
  },
);

void test(
  "late changes subscriber catches up durably before buffered live deltas",
  { timeout: 3000 },
  async (t) => {
    const h = multiplexHarness(t);
    const firstValues: (string | undefined)[] = [];
    const lateValues: (string | undefined)[] = [];
    const first = h.changes("1").subscribe({ next: (result) => firstValues.push(changeSequence(result)) });
    await flushLive();
    h.emit(0, "5");
    await flushLive();
    const late = h.changes("2").subscribe({ next: (result) => lateValues.push(changeSequence(result)) });
    assert.equal(h.catchups.length, 1);
    assert.deepEqual(h.catchups[0].request.variables, { epoch: "vault", since: "2" });
    h.emit(0, "7");
    await flushLive();
    assert.deepEqual(firstValues, ["5", "7"]);
    assert.deepEqual(lateValues, [], "live values wait until the older baseline is covered");
    h.catchups[0].response.resolve(
      json({ vaultInvalidation: { epoch: "vault", seq: "6", reset: false, families: ["PAINT"] } }),
    );
    await flushLive();
    assert.deepEqual(lateValues, ["6", "7"]);
    assert.equal(h.streams.length, 1);
    first.unsubscribe();
    late.unsubscribe();
  },
);

void test(
  "disposing during durable catch-up aborts and ignores a late response",
  { timeout: 3000 },
  async (t) => {
    const h = multiplexHarness(t);
    const first = h.plugins().subscribe({});
    await flushLive();
    const values: unknown[] = [];
    const errors: unknown[] = [];
    const late = h
      .changes()
      .subscribe({ next: (result) => values.push(result), error: (error: unknown) => errors.push(error) });
    assert.equal(h.catchups.length, 1);
    h.emit(0, "2");
    await flushLive();
    h.link.dispose();
    assert.equal(h.catchups[0].signal?.aborted, true);
    assert.equal(h.streams[0].signal?.aborted, true);
    // Deliberately emulate a fetch implementation that ignores AbortSignal.
    h.catchups[0].response.resolve(
      json({ vaultInvalidation: { epoch: "vault", seq: "1", reset: false, families: [] } }),
    );
    await flushLive();
    assert.deepEqual(values, []);
    assert.deepEqual(errors, []);
    first.unsubscribe();
    late.unsubscribe();
  },
);

void test(
  "both subscriptions can resubscribe inside final error callbacks without replacing the newer source",
  { timeout: 3000 },
  async (t) => {
    const h = multiplexHarness(t);
    const restoredChanges: (string | undefined)[] = [];
    const restoredPlugins: unknown[] = [];
    let errors = 0;
    const replacements: { unsubscribe: () => void }[] = [];
    const first = h.changes().subscribe({
      error: () => {
        errors++;
        replacements.push(
          h.changes().subscribe({ next: (result) => restoredChanges.push(changeSequence(result)) }),
        );
      },
    });
    const second = h.plugins().subscribe({
      error: () => {
        errors++;
        replacements.push(h.plugins().subscribe({ next: (result) => restoredPlugins.push(result.data) }));
      },
    });
    await flushLive();
    h.streams[0].controller.error(new Error("network disconnected"));
    await flushLive();
    assert.equal(errors, 2);
    assert.equal(h.streams.length, 2, "both replacements share the new source");
    assert.equal(h.streams[1].signal?.aborted, false, "old terminal cleanup must not stop its replacement");
    h.emit(1, "3");
    await flushLive();
    assert.deepEqual(restoredChanges, ["3"]);
    assert.deepEqual(restoredPlugins, [{ pluginInstallProgress: null }]);
    assert.equal(h.catchups.length, 0);
    first.unsubscribe();
    second.unsubscribe();
    for (const replacement of replacements) replacement.unsubscribe();
  },
);

void test(
  "plugin-first stream EOF reports an outage before a screen attaches changes",
  { timeout: 3000 },
  async (t) => {
    const disconnected = deferred<void>();
    let calls = 0;
    const scope = createVaultGraphQLClient({
      authHeaders: () => ({}),
      onDisconnect: () => {
        calls += 1;
        disconnected.resolve();
      },
      fetch: async (url) => {
        assert.equal(url, "/api/graphql/stream");
        return new Response("event: complete\ndata: null\n\n", {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    t.after(() => scope.dispose());
    scope.client.subscribe({ query: PluginInstallProgressDocument }).subscribe({});
    await disconnected.promise;
    assert.equal(calls, 1);
  },
);
