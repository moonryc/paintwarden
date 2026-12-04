import type { Revision } from "./invalidation";
import type { LiveResult } from "./live-source";
import type { LiveWorkerMessage, LiveWorkerRequest } from "./live-worker";
import type { StreamSink } from "./shared-stream";

/** A SharedWorker owns the actual fetch even on plain HTTP, where Web Locks is absent. */
export function trySharedWorkerStream(
  key: string,
  headers: Record<string, string>,
  initial: Revision,
  sink: StreamSink<LiveResult>,
): (() => void) | undefined {
  if (typeof window === "undefined" || typeof SharedWorker === "undefined") return;
  let worker: SharedWorker | undefined;
  let stopped = false;
  let paused = false;
  let cursor = initial;
  const detach = () => {
    const previous = worker;
    worker = undefined;
    if (!previous) return;
    previous.onerror = null;
    previous.port.onmessage = null;
    previous.port.onmessageerror = null;
    try {
      previous.port.postMessage({ type: "leave" } satisfies LiveWorkerRequest);
    } catch {
      // A terminated worker has already released this port's source ownership.
    }
    previous.port.close();
  };
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    detach();
    window.removeEventListener("pagehide", pause);
    window.removeEventListener("pageshow", resume);
    document.removeEventListener("freeze", pause);
    document.removeEventListener("resume", resume);
  };
  const failed = (error: unknown) => {
    if (stopped) return;
    cleanup();
    sink.error(error);
  };
  const attach = () => {
    if (stopped || paused || worker) return true;
    try {
      const candidate = new SharedWorker(new URL("./live-worker.ts", import.meta.url), {
        type: "module",
        name: key,
      });
      worker = candidate;
      candidate.onerror = (event) => {
        event.preventDefault();
        failed(new Error(event.message || "Live stream worker failed"));
      };
      candidate.port.onmessageerror = () => failed(new Error("Live stream worker message failed"));
      candidate.port.onmessage = ({ data }: MessageEvent<LiveWorkerMessage>) => {
        if (stopped || paused || worker !== candidate) return;
        switch (data.type) {
          case "next": {
            const changes = data.value.data?.vaultLive.changes;
            if (changes) cursor = { epoch: changes.epoch, seq: changes.seq };
            sink.next(data.value);
            break;
          }
          case "disconnected":
            sink.disconnected();
            break;
          case "error":
            failed(data.error.network ? new TypeError(data.error.message) : new Error(data.error.message));
            break;
          case "complete":
            cleanup();
            sink.complete();
            break;
        }
      };
      candidate.port.start();
      candidate.port.postMessage({ type: "start", headers, initial: cursor } satisfies LiveWorkerRequest);
      return true;
    } catch {
      detach();
      return false;
    }
  };
  const pause = () => {
    if (stopped || paused) return;
    paused = true;
    detach();
  };
  const resume = () => {
    if (stopped || !paused) return;
    paused = false;
    // Revalidate tab projections after changes that arrived while this port was absent.
    sink.disconnected();
    if (!attach()) failed(new Error("Live stream worker could not resume"));
  };
  if (!attach()) return;
  window.addEventListener("pagehide", pause);
  window.addEventListener("pageshow", resume);
  document.addEventListener("freeze", pause);
  document.addEventListener("resume", resume);
  return cleanup;
}
