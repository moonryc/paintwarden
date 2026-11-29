import assert from "node:assert/strict";
import test from "node:test";

import { createCrashReporter, installGlobalCrashHandlers, reportCrash } from "./crash-reporting.ts";

function fixture() {
  const reports = [];
  let time = 0;
  const report = createCrashReporter({
    send: async (payload) => reports.push(payload),
    now: () => time,
    userAgent: () => "Mozilla Chrome/123.4",
    pathname: () => "/paints?token=PRIVATE#PRIVATE",
  });
  return { reports, report, advance: (amount) => (time += amount) };
}

function errorAt(line) {
  const error = new TypeError("Component failed");
  error.stack = `TypeError: ${error.message}\n    at render (https://fixture.invalid/assets/app.js:${line}:42)`;
  return error;
}

test("crash reports retain useful error and component stacks, path only, and user agent for server scrubbing", () => {
  const { report, reports } = fixture();
  const error = errorAt(12);
  const componentStack = "\n    at Project (https://fixture.invalid/source.tsx:34:56)\n    at Provider";
  report("react", error, componentStack);
  assert.deepEqual(reports, [
    {
      kind: "react",
      message: error.message,
      stack: error.stack,
      componentStack,
      url: "/paints",
      userAgent: "Mozilla Chrome/123.4",
    },
  ]);
  assert.doesNotMatch(JSON.stringify(reports), /PRIVATE|token/);
});

test("non-Error rejections are not serialized and diagnostic fields are bounded", () => {
  const { report, reports } = fixture();
  report("unhandledrejection", {
    token: "SECRET",
    toString() {
      throw new Error("must not stringify");
    },
  });
  report("error", "simple rejection");
  const error = new Error("x".repeat(5000));
  error.stack = "x".repeat(20_000);
  report("react", error, "x".repeat(10_000));
  assert.deepEqual(
    reports.map(({ message }) => message),
    ["Non-Error rejection", "simple rejection", "x".repeat(2048)],
  );
  assert.equal(reports[2].stack.length, 8192);
  assert.equal(reports[2].componentStack.length, 2048);
  assert.doesNotMatch(JSON.stringify(reports), /SECRET/);
});

test("identical diagnostics are deduplicated for one minute, with a bounded 64-entry cache", () => {
  const { report, reports, advance } = fixture();
  report("error", errorAt(1));
  report("error", errorAt(1));
  advance(59_999);
  report("error", errorAt(1));
  assert.equal(reports.length, 1);
  advance(1);
  report("error", errorAt(1));
  assert.equal(reports.length, 2);
  for (let i = 2; i <= 65; i++) report("error", errorAt(i));
  report("error", errorAt(1)); // Oldest entry was evicted rather than growing the cache.
  assert.equal(reports.length, 67);
  report("error", errorAt(65));
  assert.equal(reports.length, 67);
});

test("reporting swallows sync and async transport failures and hostile Error properties", async () => {
  for (const send of [
    () => {
      throw new Error("offline");
    },
    () => Promise.reject(new Error("offline")),
  ]) {
    const report = createCrashReporter({ send, now: () => 0, pathname: () => "/", userAgent: () => "" });
    assert.doesNotThrow(() => report("error", new Error("failure")));
  }
  const hostile = new Error();
  Object.defineProperty(hostile, "stack", {
    get() {
      throw new Error("bad getter");
    },
  });
  assert.doesNotThrow(() => fixture().report("error", hostile));
  const report = createCrashReporter({
    send: async () => {},
    now: () => 0,
    pathname: () => "/",
    userAgent() {
      throw new Error("unavailable");
    },
  });
  assert.doesNotThrow(() => report("error", new Error()));
  await new Promise((resolve) => setImmediate(resolve)); // Unhandled rejection would fail this test.
});

test("global handlers install once, capture errors and rejections, preserve default behavior and clean up", () => {
  const target = new EventTarget();
  const calls = [];
  const report = (...args) => calls.push(args);
  const dispose = installGlobalCrashHandlers(target, report);
  assert.equal(
    installGlobalCrashHandlers(target, () => assert.fail("duplicate handler")),
    dispose,
  );
  const error = new Error("event handler failed");
  const errorEvent = new Event("error", { cancelable: true });
  Object.defineProperty(errorEvent, "error", { value: error });
  const rejection = new Event("unhandledrejection", { cancelable: true });
  Object.defineProperty(rejection, "reason", { value: "non-error reason" });
  assert.equal(target.dispatchEvent(errorEvent), true);
  assert.equal(target.dispatchEvent(rejection), true);
  assert.deepEqual(calls, [
    ["error", error],
    ["unhandledrejection", "non-error reason"],
  ]);
  dispose();
  target.dispatchEvent(errorEvent);
  assert.equal(calls.length, 2);
  const again = installGlobalCrashHandlers(target, report);
  target.dispatchEvent(errorEvent);
  assert.equal(calls.length, 3);
  again();
});

test("global event handlers swallow reporter failures and tolerate missing event payloads", () => {
  const target = new EventTarget();
  const dispose = installGlobalCrashHandlers(target, () => {
    throw new Error("reporter broke");
  });
  assert.doesNotThrow(() => target.dispatchEvent(new Event("error")));
  assert.doesNotThrow(() => target.dispatchEvent(new Event("unhandledrejection")));
  dispose();
});

test("default transport posts anonymously to the same-origin endpoint without auth headers", async () => {
  const original = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (...args) => {
      calls.push(args);
      return new Response(null, { status: 204 });
    };
    reportCrash("react", errorAt(98));
    assert.equal(calls.length, 1);
    const [url, options] = calls[0];
    assert.equal(url, "/api/diagnostics/crash");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "omit");
    assert.deepEqual(options.headers, { "content-type": "application/json" });
    assert.equal(JSON.parse(options.body).message, "Component failed");
    assert.equal(JSON.parse(options.body).url, "/");
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    globalThis.fetch = original;
  }
});

test("UTF-8 and escaped diagnostic fields together fit the endpoint body limit", () => {
  const reports = [];
  const report = createCrashReporter({
    send: async (payload) => reports.push(payload),
    now: () => 0,
    userAgent: () => "界".repeat(5000),
    pathname: () => "/" + "界".repeat(5000),
  });
  for (const character of ["界", "😀", "\u0000", "\\", '"']) {
    const error = new Error(character.repeat(10_000));
    error.stack = character.repeat(20_000);
    report("react", error, character.repeat(10_000));
  }
  assert.equal(reports.length, 5);
  for (const payload of reports) {
    assert.ok(Buffer.byteLength(JSON.stringify(payload), "utf8") < 16 * 1024);
  }
});

test("the same Error object reported globally and by React is emitted once per minute", () => {
  const { report, reports, advance } = fixture();
  const error = errorAt(5);
  report("error", error);
  report("react", error, "at Project");
  assert.equal(reports.length, 1);
  advance(60_000);
  report("react", error, "at Project");
  assert.equal(reports.length, 2);
});

test("global error events with no Error preserve the message or a fixed resource label", () => {
  const target = new EventTarget();
  const calls = [];
  const dispose = installGlobalCrashHandlers(target, (...args) => calls.push(args));
  const script = new Event("error");
  Object.defineProperty(script, "message", { value: "Script failed" });
  target.dispatchEvent(script);
  target.dispatchEvent(new Event("error"));
  assert.deepEqual(calls, [
    ["error", "Script failed"],
    ["error", "Resource error"],
  ]);
  dispose();
});

test("global installation is safe without window and rolls back a partial listener installation", () => {
  assert.doesNotThrow(() => installGlobalCrashHandlers()());
  const target = new EventTarget();
  const remove = target.removeEventListener.bind(target);
  const add = target.addEventListener.bind(target);
  const calls = [];
  target.addEventListener = (type, listener) => {
    if (type === "unhandledrejection") throw new Error("restricted API");
    add(type, listener);
  };
  target.removeEventListener = (type, listener) => {
    calls.push(type);
    remove(type, listener);
  };
  assert.doesNotThrow(() =>
    installGlobalCrashHandlers(target, () => assert.fail("partial installation leaked")),
  );
  target.dispatchEvent(new Event("error"));
  assert.deepEqual(calls, ["error", "unhandledrejection"]);
});
