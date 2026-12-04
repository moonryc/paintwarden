import { ApolloLink } from "@apollo/client";
import { ServerError } from "@apollo/client/errors";
import { print, type ExecutionResult } from "graphql";
import { Observable } from "rxjs";

import { VaultInvalidationDocument, type VaultInvalidationQuery } from "./generated/graphql";
import type { Revision } from "./invalidation";
import { connectLiveSource, type LiveResult, type LiveSourceOptions } from "./live-source";
import { browserSharingEnvironment, shareStream, type StreamSink } from "./shared-stream";
import { trySharedWorkerStream } from "./shared-worker-stream";

type Options = LiveSourceOptions & { onDisconnect?: () => void };
type Listener = {
  operation: string;
  sink: { next: (value: ExecutionResult) => void; error: (error: unknown) => void; complete: () => void };
};

// A name, not an authentication boundary: authorization still happens at the
// server. Do not put bearer credentials themselves in worker/channel names.
function scopeKey(headers: Record<string, string>) {
  const source = JSON.stringify(Object.entries(headers).sort(([a], [b]) => a.localeCompare(b)));
  let a = 2166136261;
  let b = 5381;
  for (const character of source) {
    a = Math.imul(a ^ character.charCodeAt(0), 16777619);
    b = Math.imul(b, 33) ^ character.charCodeAt(0);
  }
  return `${a >>> 0}-${b >>> 0}`;
}

/** Existing Apollo subscribers share one combined source, including in Electron. */
export function createVaultSSELink(options: Options) {
  const listeners = new Set<Listener>();
  const cancellations = new Set<() => void>();
  let disposed = false;
  const browser = typeof window !== "undefined" && !("paintwardenDesktop" in window);
  const environment = browser ? browserSharingEnvironment() : undefined;
  const canShareWorker = browser && typeof SharedWorker !== "undefined";
  // Browser login sets an HttpOnly session cookie as well as returning a bearer
  // token to the signing-in tab. New tabs have only the cookie. Use that common
  // browser identity for the stream, or the login tab would elect a second leader.
  // Electron's proxy needs its explicit bearer and never takes this path.
  const streamOptions: LiveSourceOptions = browser
    ? {
        ...options,
        authHeaders: () =>
          Object.fromEntries(
            Object.entries(options.authHeaders()).filter(([name]) => name.toLowerCase() !== "authorization"),
          ),
      }
    : options;
  let cursor: Revision = { epoch: "", seq: "0" };
  let latest: LiveResult | undefined;
  let stop: (() => void) | undefined;
  let ended = false;
  const deliver = (listener: Listener, result: LiveResult) => {
    if (result.errors?.length) {
      listener.sink.next({ errors: result.errors });
      return;
    }
    const live = result.data?.vaultLive;
    if (!live) return;
    if (listener.operation === "VaultChanges" && live.changes)
      listener.sink.next({ data: { vaultChanges: live.changes } });
    if (listener.operation === "PluginInstallProgress")
      listener.sink.next({ data: { pluginInstallProgress: live.pluginInstallProgress } });
  };
  const finish = (error?: unknown) => {
    ended = true;
    const previous = stop;
    stop = undefined;
    latest = undefined;
    previous?.();
    for (const listener of [...listeners]) {
      if (error !== undefined) listener.sink.error(error);
      else listener.sink.complete();
    }
  };
  const sourceSink: StreamSink<LiveResult> = {
    next(result) {
      const revision = result.data?.vaultLive.changes;
      if (revision) cursor = { epoch: revision.epoch, seq: revision.seq };
      latest = result;
      for (const listener of [...listeners]) deliver(listener, result);
    },
    disconnected: () => options.onDisconnect?.(),
    error: (error) => finish(error),
    complete: () => {
      // The plugin observer can start the source before a screen establishes a
      // VaultChanges baseline. An unexpected clean EOF is still a vault outage;
      // permanent GraphQL errors retain their own auth/operation semantics.
      if (!disposed && !latest?.errors?.length) options.onDisconnect?.();
      finish();
    },
  };
  const snapshot = (value: LiveResult): LiveResult =>
    value.data ? { ...value, data: { vaultLive: { ...value.data.vaultLive, changes: null } } } : value;
  const start = () => {
    ended = false;
    const key = scopeKey(streamOptions.authHeaders());
    // On insecure LAN HTTP Web Locks is unavailable; a SharedWorker owns the
    // fetch instead. Unsupported browsers still get only one connection/tab.
    const workerStop =
      !environment && canShareWorker
        ? trySharedWorkerStream(key, streamOptions.authHeaders(), cursor, sourceSink)
        : undefined;
    stop =
      workerStop ??
      shareStream({
        key,
        environment,
        connect: (sink) => connectLiveSource(streamOptions, cursor, sink),
        sink: sourceSink,
        snapshot,
      });
  };
  const link = new ApolloLink(
    (operation) =>
      new Observable((observer) => {
        if (disposed) {
          observer.complete();
          return;
        }
        if (!["VaultChanges", "PluginInstallProgress"].includes(operation.operationName ?? "")) {
          observer.error(new Error(`Unsupported live operation: ${operation.operationName}`));
          return;
        }
        const wasRunning = Boolean(stop) && !ended;
        if (!wasRunning && operation.operationName === "VaultChanges")
          cursor = {
            epoch: String(operation.variables.epoch ?? ""),
            seq: String(operation.variables.since ?? "0"),
          };
        let active = true;
        let catchingUp =
          operation.operationName === "VaultChanges" &&
          (wasRunning || Boolean(environment) || canShareWorker);
        const buffered: ExecutionResult[] = [];
        const listener: Listener = {
          operation: operation.operationName ?? "",
          sink: {
            next(value) {
              if (catchingUp) buffered.push(value);
              else observer.next(value);
            },
            error: (error) => observer.error(error),
            complete: () => observer.complete(),
          },
        };
        listeners.add(listener);
        if (operation.operationName === "PluginInstallProgress" && latest && wasRunning)
          deliver(listener, snapshot(latest));
        if (!wasRunning) start();
        const abort = new AbortController();
        let catchupTimer: ReturnType<typeof setTimeout> | undefined;
        if (catchingUp) {
          // Do not retain live envelopes forever behind a hung follower probe.
          catchupTimer = setTimeout(() => {
            observer.error(new TypeError("Live catch-up timed out"));
            abort.abort();
          }, 30_000);
          // A follower's baseline may predate the leader's cursor by arbitrarily
          // long. Its own durable catch-up (with live deltas buffered meanwhile)
          // is essential: replaying only the last broadcast silently loses families.
          void (async () => {
            const response = await (options.fetch ?? fetch)("/api/graphql", {
              method: "POST",
              credentials: "same-origin",
              signal: abort.signal,
              headers: { ...options.authHeaders(), "content-type": "application/json" },
              body: JSON.stringify({
                query: print(VaultInvalidationDocument),
                operationName: "VaultInvalidation",
                variables: operation.variables,
              }),
            });
            if (!response.ok) {
              // Keep status/auth classification identical to Apollo's HTTP link.
              throw new ServerError("Live catch-up request failed", {
                response,
                bodyText: await response.text(),
              });
            }
            const result = (await response.json()) as ExecutionResult<VaultInvalidationQuery>;
            if (!active) return;
            observer.next(
              result.errors?.length
                ? { errors: result.errors }
                : { data: { vaultChanges: result.data?.vaultInvalidation } },
            );
            catchingUp = false;
            clearTimeout(catchupTimer);
            for (const value of buffered) {
              if (active) observer.next(value);
            }
            buffered.length = 0;
          })().catch((error: unknown) => {
            if (active) observer.error(error);
          });
        }
        const cancel = () => {
          active = false;
          listeners.delete(listener);
          abort.abort();
          clearTimeout(catchupTimer);
          buffered.length = 0;
          cancellations.delete(cancel);
        };
        cancellations.add(cancel);
        return cancel;
      }),
  );
  return Object.assign(link, {
    dispose() {
      disposed = true;
      stop?.();
      stop = undefined;
      latest = undefined;
      for (const cancel of [...cancellations]) cancel();
      listeners.clear();
    },
  });
}
