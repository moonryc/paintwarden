import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { shareStream, type SharingEnvironment, type StreamSink } from "./shared-stream";

type Value = { revision: number; changes: string[] };
type Tab = {
  dispose: () => void;
  lifecycle: EventTarget;
  values: Value[];
  errors: unknown[];
  readonly disconnects: number;
  readonly completions: number;
};

class FakeChannel extends EventTarget {
  onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;

  constructor(
    readonly name: string,
    private readonly peers: Set<FakeChannel>,
  ) {
    super();
    peers.add(this);
  }

  postMessage(data: unknown) {
    if (this.closed) throw new Error("Channel closed");
    for (const peer of this.peers) {
      if (peer === this || peer.name !== this.name || peer.closed) continue;
      const copy = structuredClone(data);
      // BroadcastChannel delivers asynchronously and does not echo to its sender.
      queueMicrotask(() => {
        if (!peer.closed) peer.onmessage?.({ data: copy } as MessageEvent);
      });
    }
  }

  close() {
    this.closed = true;
    this.peers.delete(this);
  }
}

type LockRequest = {
  name: string;
  signal?: AbortSignal;
  callback: () => unknown;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
};

class FakeLocks {
  private readonly held = new Set<string>();
  private readonly pending: LockRequest[] = [];

  request = (name: string, options: LockOptions, callback: () => unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const request = { name, signal: options.signal, callback, resolve, reject };
      this.pending.push(request);
      options.signal?.addEventListener(
        "abort",
        () => {
          const index = this.pending.indexOf(request);
          // Aborting a queued request must not revoke a lock already granted.
          if (index < 0) return;
          this.pending.splice(index, 1);
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true },
      );
      queueMicrotask(() => this.drain());
    });

  private drain() {
    for (const request of [...this.pending]) {
      if (this.held.has(request.name)) continue;
      this.pending.splice(this.pending.indexOf(request), 1);
      if (request.signal?.aborted) {
        request.reject(new DOMException("Aborted", "AbortError"));
        continue;
      }
      this.held.add(request.name);
      void Promise.resolve()
        .then(request.callback)
        .then(request.resolve, request.reject)
        .finally(() => {
          this.held.delete(request.name);
          this.drain();
        });
    }
  }
}

async function flush() {
  // Drain channel tasks, lock callback/release chains, and their follow-up tasks.
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

function harness(
  t: TestContext,
  mode: "locks" | "none" | "broken-channel" | "rejected-locks" | "throwing-locks" = "locks",
) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 100_000 });
  t.mock.method(Math, "random", () => 0.5);
  const peers = new Set<FakeChannel>();
  const locks = new FakeLocks();
  const connections: { tab: number; sink: StreamSink<Value>; closed: boolean }[] = [];
  const events: string[] = [];
  const tabs: Tab[] = [];
  let maximumActive = 0;

  function addTab(key = "account:live"): Tab {
    const index = tabs.length;
    const lifecycle = new EventTarget();
    const values: Value[] = [];
    const errors: unknown[] = [];
    let disconnects = 0;
    let completions = 0;
    const environment: SharingEnvironment | undefined =
      mode === "none"
        ? undefined
        : {
            channel: (name) => {
              if (mode === "broken-channel") throw new Error("BroadcastChannel unavailable");
              return new FakeChannel(name, peers) as unknown as BroadcastChannel;
            },
            locks: (mode === "throwing-locks"
              ? {
                  request: () => {
                    throw new DOMException("Denied", "SecurityError");
                  },
                }
              : mode === "rejected-locks"
                ? { request: () => Promise.reject(new DOMException("Denied", "SecurityError")) }
                : locks) as unknown as SharingEnvironment["locks"],
            lifecycle,
          };
    const dispose = shareStream<Value>({
      key,
      environment,
      snapshot: (value) => ({ ...value, changes: [] }),
      connect(sink) {
        const connection = { tab: index, sink, closed: false };
        connections.push(connection);
        events.push(`open:${index}`);
        maximumActive = Math.max(maximumActive, connections.filter((item) => !item.closed).length);
        return () => {
          assert.equal(connection.closed, false, "connection cleanup runs exactly once");
          connection.closed = true;
          events.push(`close:${index}`);
        };
      },
      sink: {
        next: (value) => values.push(value),
        error: (error) => errors.push(error),
        disconnected: () => disconnects++,
        complete: () => completions++,
      },
    });
    const tab = {
      dispose,
      lifecycle,
      values,
      errors,
      get disconnects() {
        return disconnects;
      },
      get completions() {
        return completions;
      },
    };
    tabs.push(tab);
    return tab;
  }

  t.after(async () => {
    for (const tab of tabs) tab.dispose();
    await flush();
    assert.equal(connections.filter((item) => !item.closed).length, 0);
    assert.equal(peers.size, 0);
  });
  return {
    addTab,
    connections,
    events,
    peers,
    get active() {
      return connections.filter((item) => !item.closed);
    },
    get maximumActive() {
      return maximumActive;
    },
    async advance(ms: number) {
      // Allow promise and channel delivery between simulated browser tasks.
      for (let remaining = ms; remaining > 0; remaining -= 25) {
        t.mock.timers.tick(Math.min(remaining, 25));
        await flush();
      }
    },
  };
}

void test("five tabs hold one Web Lock connection and broadcast values and transformed late snapshots", async (t) => {
  const h = harness(t);
  const tabs = Array.from({ length: 5 }, () => h.addTab());
  await flush();
  assert.equal(h.active.length, 1);
  assert.equal(h.maximumActive, 1);
  const value = { revision: 7, changes: ["paint-updated"] };
  h.active[0].sink.next(value);
  await flush();
  for (const tab of tabs) assert.deepEqual(tab.values, [value]);
  const late = h.addTab();
  await flush();
  assert.deepEqual(late.values, [{ revision: 7, changes: [] }]);
  assert.deepEqual(value.changes, ["paint-updated"], "snapshot transformation leaves original intact");
  assert.equal(h.active.length, 1);
});

void test("disposing the lock leader closes its stream before a waiting tab takes over", async (t) => {
  const h = harness(t);
  const tabs = Array.from({ length: 5 }, () => h.addTab());
  await flush();
  const leader = h.active[0].tab;
  tabs[leader].dispose();
  assert.equal(h.active.length, 0, "dispose closes synchronously");
  await flush();
  assert.equal(h.active.length, 1);
  assert.notEqual(h.active[0].tab, leader);
  assert.equal(h.maximumActive, 1);
  assert.ok(h.events.indexOf(`close:${leader}`) < h.events.indexOf(`open:${h.active[0].tab}`));
  for (const tab of tabs.filter((_, index) => index !== leader)) assert.equal(tab.disconnects, 1);
});

void test("disconnect, network error, ordinary error and completion fan out to every tab", async (t) => {
  const h = harness(t);
  const tabs = Array.from({ length: 5 }, () => h.addTab());
  await flush();
  const stream = h.active[0].sink;
  stream.disconnected();
  stream.error(new TypeError("network down"));
  stream.error(new Error("subscription rejected"));
  stream.complete();
  await flush();
  for (const tab of tabs) {
    assert.equal(tab.disconnects, 1);
    assert.equal(tab.completions, 1);
    assert.equal(tab.errors.length, 2);
    assert.ok(tab.errors[0] instanceof TypeError);
    assert.equal(tab.errors[0].message, "network down");
    assert.ok(tab.errors[1] instanceof Error);
    assert.equal(tab.errors[1].message, "subscription rejected");
    assert.equal(tab.errors[1] instanceof TypeError, false);
  }
});

void test("pagehide releases ownership; pageshow rejoins without duplicating the connection", async (t) => {
  const h = harness(t);
  const tabs = [h.addTab(), h.addTab()];
  await h.advance(300);
  const leader = h.active[0].tab;
  tabs[leader].lifecycle.dispatchEvent(new Event("pagehide"));
  assert.equal(h.active.length, 0);
  await h.advance(300);
  assert.equal(h.active.length, 1);
  assert.notEqual(h.active[0].tab, leader);
  const value = { revision: 9, changes: ["new"] };
  h.active[0].sink.next(value);
  await flush();
  assert.deepEqual(tabs[leader].values, [], "hidden page ignores channel messages");
  const beforeResume = tabs[leader].disconnects;
  tabs[leader].lifecycle.dispatchEvent(new Event("pageshow"));
  assert.equal(tabs[leader].disconnects, beforeResume + 1, "resume catches up missed invalidations");
  await h.advance(300);
  assert.equal(h.active.length, 1);
  assert.equal(h.maximumActive, 1);
  assert.deepEqual(tabs[leader].values, [{ revision: 9, changes: [] }]);
});

for (const mode of ["none", "broken-channel"] as const) {
  void test(`${mode}: unsupported sharing connects separately in each tab`, async (t) => {
    const h = harness(t, mode);
    const tabs = Array.from({ length: 5 }, () => h.addTab());
    assert.equal(h.active.length, 5);
    assert.equal(h.peers.size, 0);
    const value = { revision: 1, changes: [] };
    h.active[0].sink.next(value);
    assert.deepEqual(tabs[0].values, [value]);
    for (const tab of tabs.slice(1)) assert.deepEqual(tab.values, []);
    await flush();
  });
}

for (const mode of ["rejected-locks", "throwing-locks"] as const) {
  void test(`${mode}: fall back per tab without duplicate channel fanout`, async (t) => {
    const h = harness(t, mode);
    const tabs = Array.from({ length: 5 }, () => h.addTab());
    await flush();
    assert.equal(h.active.length, 5);
    const value = { revision: 1, changes: ["changed"] };
    h.active[0].sink.next(value);
    h.active[0].sink.disconnected();
    await flush();
    assert.deepEqual(tabs[0].values, [value]);
    assert.equal(tabs[0].disconnects, 1);
    for (const tab of tabs.slice(1)) {
      assert.deepEqual(tab.values, []);
      assert.equal(tab.disconnects, 0);
    }
    assert.equal(h.peers.size, 0, "failed sharing closes every channel");
    tabs[0].lifecycle.dispatchEvent(new Event("pagehide"));
    assert.equal(h.active.length, 4);
    tabs[0].lifecycle.dispatchEvent(new Event("pageshow"));
    await flush();
    assert.equal(h.active.length, 5);
    assert.equal(h.connections.length, 6, "fallback lifecycle opens once, without retry loops");
  });
}

void test("a disposed queued follower cannot become leader or receive more events", async (t) => {
  const h = harness(t);
  const tabs = Array.from({ length: 3 }, () => h.addTab());
  await flush();
  assert.equal(h.active[0].tab, 0);
  tabs[1].dispose();
  tabs[0].dispose();
  await flush();
  assert.equal(h.active.length, 1);
  assert.equal(h.active[0].tab, 2);
  h.active[0].sink.next({ revision: 1, changes: [] });
  await flush();
  assert.deepEqual(tabs[1].values, []);
  tabs[1].lifecycle.dispatchEvent(new Event("pageshow"));
  await flush();
  assert.equal(h.connections.length, 2, "disposed lifecycle listeners cannot resurrect a connection");
  assert.equal(h.maximumActive, 1);
});

void test("different account/stream keys never share a connection or broadcast data", async (t) => {
  const h = harness(t);
  const first = h.addTab("account-a:live");
  const second = h.addTab("account-b:live");
  await flush();
  assert.equal(h.active.length, 2);
  h.active.find((connection) => connection.tab === 0)!.sink.next({ revision: 1, changes: [] });
  await flush();
  assert.equal(first.values.length, 1);
  assert.deepEqual(second.values, []);
});

void test("late callbacks from a released leader cannot post to a closed channel or disturb its successor", async (t) => {
  const h = harness(t);
  const first = h.addTab();
  const follower = h.addTab();
  await flush();
  const old = h.active[0].sink;
  first.dispose();
  await flush();
  assert.equal(h.active.length, 1);
  assert.doesNotThrow(() => {
    old.next({ revision: 99, changes: ["obsolete"] });
    old.disconnected();
    old.error(new TypeError("late abort rejection"));
    old.complete();
  });
  await flush();
  assert.deepEqual(first.values, []);
  assert.deepEqual(follower.values, []);
  assert.deepEqual(follower.errors, []);
  assert.equal(follower.completions, 0);
  assert.equal(follower.disconnects, 1, "only the actual leader handover was announced");
});
