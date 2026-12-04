import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

import type { Revision } from "./invalidation";
import type { LiveResult, LiveSourceOptions } from "./live-source";
import { installLiveWorker, type LiveWorkerMessage, type LiveWorkerRequest } from "./live-worker";
import type { StreamSink } from "./shared-stream";

const initialValue: LiveResult = {
  data: {
    vaultLive: {
      changes: { epoch: "live", seq: "12", reset: false, families: ["LIBRARY"] },
      pluginInstallProgress: {
        id: "install-job",
        stage: "IMAGES",
        done: 3,
        total: 10,
        percent: 32.5,
        cancellable: true,
        error: null,
        errorCode: null,
        errorParameters: [],
      },
    },
  },
};

type Source = {
  options: LiveSourceOptions;
  initial: Revision;
  sink: StreamSink<LiveResult>;
  closed: boolean;
};

async function promptly<T>(promise: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Missing worker message")), 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

type WorkerTab = {
  closed: Promise<void>;
  next: () => Promise<LiveWorkerMessage>;
  leave: () => Promise<void>;
  queued: () => number;
  dispose: () => void;
};

function harness(t: TestContext) {
  const sources: Source[] = [];
  const tabs: WorkerTab[] = [];
  const urls: string[] = [];
  const scope: Parameters<typeof installLiveWorker>[0] = {
    onconnect: null,
    location: { origin: "http://192.168.1.2:48177" },
    fetch: (input) => {
      urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return Promise.resolve(new Response(""));
    },
  };
  const stopWorker = installLiveWorker(scope, (options, initial, sink) => {
    const source = { options, initial, sink, closed: false };
    sources.push(source);
    // A synchronous first snapshot also verifies setup cannot accidentally open
    // another source before the first connect call returns its cleanup.
    sink.next(structuredClone(initialValue));
    return () => {
      source.closed = true;
    };
  });
  function join(initial: Revision = { epoch: "query", seq: "10" }): WorkerTab {
    const channel = new MessageChannel();
    const queue: LiveWorkerMessage[] = [];
    let receive: ((message: LiveWorkerMessage) => void) | undefined;
    channel.port2.onmessage = ({ data }: MessageEvent<LiveWorkerMessage>) => {
      if (receive) {
        const resolve = receive;
        receive = undefined;
        resolve(data);
      } else queue.push(data);
    };
    const closed = new Promise<void>((resolve) => {
      channel.port1.addEventListener("close", () => resolve(), { once: true });
    });
    scope.onconnect!({ ports: [channel.port1] });
    channel.port2.postMessage({
      type: "start",
      headers: { authorization: "Bearer fixture" },
      initial,
    } satisfies LiveWorkerRequest);
    const tab = {
      closed,
      next: () =>
        promptly(
          queue.length
            ? Promise.resolve(queue.shift()!)
            : new Promise<LiveWorkerMessage>((resolve) => {
                receive = resolve;
              }),
        ),
      leave: () => {
        channel.port2.postMessage({ type: "leave" } satisfies LiveWorkerRequest);
        return promptly(closed);
      },
      queued: () => queue.length,
      dispose: () => {
        channel.port1.close();
        channel.port2.close();
      },
    };
    tabs.push(tab);
    return tab;
  }
  t.after(() => {
    stopWorker();
    for (const tab of tabs) tab.dispose();
  });
  return { sources, scope, urls, join, stopWorker };
}

void test("five worker ports share one source; late joins replay only the current plugin snapshot", async (t) => {
  const h = harness(t);
  const tabs = [];
  for (let i = 0; i < 5; i++) {
    const tab = h.join();
    tabs.push(tab);
    const message = await tab.next();
    assert.equal(message.type, "next");
    if (message.type !== "next") throw new Error("Expected snapshot");
    assert.deepEqual(
      message.value.data?.vaultLive.pluginInstallProgress,
      initialValue.data!.vaultLive.pluginInstallProgress,
    );
    assert.deepEqual(
      message.value.data?.vaultLive.changes,
      i === 0 ? initialValue.data!.vaultLive.changes : null,
    );
    assert.equal(h.sources.length, 1);
  }
  assert.deepEqual(h.sources[0].options.authHeaders(), { authorization: "Bearer fixture" });
  await h.sources[0].options.fetch!("/api/graphql/stream");
  assert.deepEqual(h.urls, ["http://192.168.1.2:48177/api/graphql/stream"]);
  h.sources[0].sink.next(initialValue);
  for (const tab of tabs) assert.deepEqual(await tab.next(), { type: "next", value: initialValue });
});

void test("one leaving port preserves the source; last leave stops it and a new join uses its initial cursor", async (t) => {
  const h = harness(t);
  const first = h.join();
  await first.next();
  const second = h.join();
  await second.next();
  await first.leave();
  assert.equal(h.sources[0].closed, false);
  h.sources[0].sink.next(initialValue);
  assert.deepEqual(await second.next(), { type: "next", value: initialValue });
  await second.leave();
  assert.equal(h.sources[0].closed, true);
  const initial = { epoch: "resumed", seq: "9007199254740000" };
  const resumed = h.join(initial);
  const snapshot = await resumed.next();
  assert.equal(h.sources.length, 2);
  assert.deepEqual(h.sources[1].initial, initial);
  assert.deepEqual(snapshot, { type: "next", value: initialValue });
});

for (const terminal of ["network-error", "error", "complete"] as const)
  void test(`worker broadcasts disconnect and ${terminal} to every port, releasing the source`, async (t) => {
    const h = harness(t);
    const tabs = [];
    for (let i = 0; i < 3; i++) {
      const tab = h.join();
      await tab.next();
      tabs.push(tab);
    }
    const source = h.sources[0];
    source.sink.disconnected();
    for (const tab of tabs) assert.deepEqual(await tab.next(), { type: "disconnected" });
    if (terminal === "complete") source.sink.complete();
    else source.sink.error(terminal === "network-error" ? new TypeError("offline") : new Error("failure"));
    for (const tab of tabs)
      assert.deepEqual(
        await tab.next(),
        terminal === "complete"
          ? { type: "complete" }
          : {
              type: "error",
              error: {
                message: terminal === "network-error" ? "offline" : "failure",
                network: terminal === "network-error",
              },
            },
      );
    assert.equal(source.closed, true);
    const fresh = h.join();
    assert.deepEqual(await fresh.next(), { type: "next", value: initialValue });
    assert.equal(h.sources.length, 2);
  });

void test("worker disposal closes all ports and fences stale source callbacks", async (t) => {
  const h = harness(t);
  const first = h.join();
  await first.next();
  const second = h.join();
  await second.next();
  h.stopWorker();
  await promptly(Promise.all([first.closed, second.closed]));
  assert.equal(h.scope.onconnect, null);
  assert.equal(h.sources[0].closed, true);
  h.sources[0].sink.next(initialValue);
  h.sources[0].sink.disconnected();
  h.sources[0].sink.error(new TypeError("stale"));
  h.sources[0].sink.complete();
  await setImmediate();
  assert.equal(first.queued(), 0);
  assert.equal(second.queued(), 0);
});
