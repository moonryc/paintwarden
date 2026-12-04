import { connectLiveSource, type LiveResult } from "./live-source";
import type { Revision } from "./invalidation";

export type LiveWorkerRequest =
  { type: "start"; headers: Record<string, string>; initial: Revision } | { type: "leave" };
export type LiveWorkerMessage =
  | { type: "next"; value: LiveResult }
  | { type: "disconnected" }
  | { type: "error"; error: { message: string; network: boolean } }
  | { type: "complete" };

// This package also builds with DOM (without WebWorker) libraries. Keep the worker
// boundary structural rather than installing incompatible ambient Window globals.
type LiveWorkerScope = {
  onconnect: ((event: { ports: readonly MessagePort[] }) => void) | null;
  location: { origin: string };
  fetch: typeof fetch;
};

export function installLiveWorker(scope: LiveWorkerScope, connect = connectLiveSource) {
  const ports = new Set<MessagePort>();
  let stopSource: (() => void) | undefined;
  let latest: LiveResult | undefined;
  let generation = 0;
  const stop = () => {
    generation++;
    const dispose = stopSource;
    stopSource = undefined;
    latest = undefined;
    dispose?.();
  };
  const remove = (port: MessagePort) => {
    ports.delete(port);
    port.onmessage = null;
    port.onmessageerror = null;
    port.close();
    if (!ports.size) stop();
  };
  const send = (port: MessagePort, message: LiveWorkerMessage) => {
    try {
      port.postMessage(message);
    } catch {
      remove(port);
    }
  };
  const broadcast = (message: LiveWorkerMessage) => {
    for (const port of ports) send(port, message);
  };
  const finish = (message: LiveWorkerMessage) => {
    stop();
    broadcast(message);
    // Terminal delivery owns no live source. Adapters close their ports after
    // consuming it; a later subscriber may open a new stream independently.
    ports.clear();
  };
  scope.onconnect = ({ ports: incoming }) => {
    for (const port of incoming) {
      port.onmessage = ({ data }: MessageEvent<LiveWorkerRequest>) => {
        if (data.type === "leave") {
          remove(port);
          return;
        }
        if (data.type !== "start" || ports.has(port)) return;
        ports.add(port);
        if (latest) send(port, { type: "next", value: latest });
        if (stopSource || !ports.has(port)) return;
        const current = ++generation;
        try {
          const dispose = connect(
            {
              authHeaders: () => data.headers,
              fetch: (input, init) =>
                scope.fetch(typeof input === "string" ? new URL(input, scope.location.origin) : input, init),
            },
            data.initial,
            {
              next(value) {
                if (current !== generation) return;
                const live = value.data?.vaultLive;
                if (live)
                  latest = {
                    data: { vaultLive: { changes: null, pluginInstallProgress: live.pluginInstallProgress } },
                  };
                broadcast({ type: "next", value });
              },
              disconnected() {
                if (current === generation) broadcast({ type: "disconnected" });
              },
              error(error) {
                if (current === generation)
                  finish({
                    type: "error",
                    error: {
                      message: error instanceof Error ? error.message : String(error),
                      network: error instanceof TypeError,
                    },
                  });
              },
              complete() {
                if (current === generation) finish({ type: "complete" });
              },
            },
          );
          // Also handle an injected/synchronous source finishing during setup.
          if (current === generation) stopSource = dispose;
          else dispose();
        } catch (error) {
          finish({
            type: "error",
            error: {
              message: error instanceof Error ? error.message : String(error),
              network: error instanceof TypeError,
            },
          });
        }
      };
      port.onmessageerror = () => remove(port);
      port.start();
    }
  };
  return () => {
    scope.onconnect = null;
    stop();
    for (const port of [...ports]) remove(port);
  };
}

const scope = globalThis as unknown as LiveWorkerScope;
if (typeof document === "undefined" && "onconnect" in scope) installLiveWorker(scope);
