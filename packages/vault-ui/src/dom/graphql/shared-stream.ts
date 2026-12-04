/** Same-origin stream election. No credentials or requests are sent over the channel. */
export type StreamSink<T> = {
  next: (value: T) => void;
  disconnected: () => void;
  error: (error: unknown) => void;
  complete: () => void;
};
type Message<T> = {
  sender: string;
  type: "hello" | "value" | "snapshot" | "disconnected" | "error" | "complete" | "released";
  value?: T;
  error?: { message: string; network: boolean };
};
export type SharingEnvironment = {
  channel: (name: string) => BroadcastChannel;
  locks: Pick<LockManager, "request">;
  lifecycle?: Pick<Window, "addEventListener" | "removeEventListener">;
};

export function browserSharingEnvironment(): SharingEnvironment | undefined {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined" || !navigator.locks) return;
  return { channel: (name) => new BroadcastChannel(name), locks: navigator.locks, lifecycle: window };
}

/** One lock owner fetches; followers receive deltas and plugin snapshots. */
export function shareStream<T>(options: {
  key: string;
  environment?: SharingEnvironment;
  connect: (sink: StreamSink<T>) => () => void;
  sink: StreamSink<T>;
  snapshot: (value: T) => T;
}): () => void {
  const { environment, sink } = options;
  if (!environment) return options.connect(sink);
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  const name = `paintwarden-live-v1:${options.key}`;
  let stopped = false;
  let paused = false;
  let sharing = true;
  let generation = 0;
  let channel: BroadcastChannel;
  try {
    channel = environment.channel(name);
  } catch {
    return options.connect(sink);
  }
  let stopConnection: (() => void) | undefined;
  let latest: T | undefined;
  let releaseLock: (() => void) | undefined;
  let lockAbort: AbortController | undefined;
  const send = (message: Omit<Message<T>, "sender">) => {
    if (sharing) channel.postMessage({ ...message, sender: id });
  };
  const demote = () => {
    generation++;
    stopConnection?.();
    stopConnection = undefined;
    latest = undefined;
  };
  const promote = () => {
    if (stopped || paused || stopConnection) return;
    if (!sharing) {
      stopConnection = options.connect(sink);
      return;
    }
    const current = ++generation;
    const stale = () => stopped || paused || current !== generation;
    stopConnection = options.connect({
      next(value) {
        if (stale()) return;
        latest = value;
        send({ type: "value", value });
        sink.next(value);
      },
      disconnected() {
        if (stale()) return;
        send({ type: "disconnected" });
        sink.disconnected();
      },
      error(error) {
        if (stale()) return;
        send({
          type: "error",
          error: {
            message: error instanceof Error ? error.message : String(error),
            network: error instanceof TypeError,
          },
        });
        sink.error(error);
      },
      complete() {
        if (stale()) return;
        send({ type: "complete" });
        sink.complete();
      },
    });
  };
  const requestLock = () => {
    if (stopped || paused || lockAbort) return;
    if (!sharing) {
      promote();
      return;
    }
    const abort = new AbortController();
    lockAbort = abort;
    // Some implementations throw synchronously rather than returning a rejected
    // promise. Normalize both failures before falling back to an isolated stream.
    void Promise.resolve()
      .then(() =>
        environment.locks.request(name, { signal: abort.signal }, async () => {
          if (stopped || paused) return;
          await new Promise<void>((resolve) => {
            releaseLock = resolve;
            promote();
          });
          releaseLock = undefined;
          demote();
        }),
      )
      .catch(() => {
        demote();
        // A permissions/browser implementation failure should degrade to one
        // multiplexed connection per tab, not a hot rejected-lock request loop.
        if (!abort.signal.aborted && !stopped && !paused) {
          sharing = false;
          channel.close();
          promote();
        }
      })
      .finally(() => {
        if (lockAbort === abort) lockAbort = undefined;
        if (abort.signal.aborted && !stopped && !paused) requestLock();
      });
  };
  channel.onmessage = ({ data }: MessageEvent<Message<T>>) => {
    if (!sharing || stopped || paused || !data || data.sender === id) return;
    switch (data.type) {
      case "hello":
        if (stopConnection && latest !== undefined)
          send({ type: "snapshot", value: options.snapshot(latest) });
        break;
      case "value":
      case "snapshot":
        if (data.value !== undefined) sink.next(data.value);
        break;
      case "disconnected":
        sink.disconnected();
        break;
      case "error":
        sink.error(data.error?.network ? new TypeError(data.error.message) : new Error(data.error?.message));
        break;
      case "complete":
        sink.complete();
        break;
      case "released":
        sink.disconnected();
        break;
    }
  };
  const pause = () => {
    paused = true;
    const wasLeader = Boolean(stopConnection);
    demote();
    lockAbort?.abort();
    releaseLock?.();
    if (wasLeader) send({ type: "released" });
  };
  const resume = () => {
    if (stopped) return;
    const wasPaused = paused;
    paused = false;
    // Followers may have missed invalidations while in the back-forward cache.
    // A snapshot deliberately strips changes, so request a query catch-up too.
    if (wasPaused) sink.disconnected();
    send({ type: "hello" });
    requestLock();
  };
  environment.lifecycle?.addEventListener("pagehide", pause);
  environment.lifecycle?.addEventListener("pageshow", resume);
  resume();
  return () => {
    stopped = true;
    pause();
    environment.lifecycle?.removeEventListener("pagehide", pause);
    environment.lifecycle?.removeEventListener("pageshow", resume);
    channel.close();
  };
}
