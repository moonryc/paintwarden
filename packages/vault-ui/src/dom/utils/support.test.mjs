import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { buildBugReportUrl } from "./support.ts";
const require = createRequire(import.meta.url);
const desktop = require("../../../../../apps/paintwarden-electron/desktop-support.cjs");
const languages = ["en", "es", "fr", "de", "it", "pt-BR", "nl", "pl", "ru", "ja", "ko", "zh-Hans", "zh-Hant"];
test("bug-report URL carries only supported language, with desktop parity for every locale", () => {
  for (const language of [
    ...languages,
    "private@example.invalid",
    "en&token=PRIVATE",
    "EN",
    "",
    null,
    undefined,
  ]) {
    const input = {
      language,
      get version() {
        throw new Error("Must not read diagnostics");
      },
      get os() {
        throw new Error("Must not read platform");
      },
      get mode() {
        throw new Error("Must not read connection");
      },
      serverVersion: "PRIVATE",
      migrationState: "PRIVATE",
      crashEntries: [{ message: "PRIVATE", stack: "PRIVATE" }],
      recentErrors: ["PRIVATE"],
      notes: "PRIVATE",
      token: "PRIVATE",
    };
    const url = buildBugReportUrl(input);
    const expectedLanguage = languages.includes(language) ? language : "en";
    assert.equal(url, `https://paintwarden.com/report-a-bug/?lang=${expectedLanguage}`);
    assert.equal(url, desktop.buildBugReportUrl(input));
    assert.ok(desktop.allowedBugReportUrl(url));
    assert.deepEqual([...new URL(url).searchParams.keys()], ["lang"]);
    assert.ok(!url.includes("PRIVATE"));
  }
});

test("browser report opens synchronously with no diagnostics, fetch or environment reads", async (t) => {
  const { reportBug } = await import("./support.ts");
  const previous = globalThis.window;
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
    if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    else delete globalThis.navigator;
  });
  const opened = [];
  globalThis.window = {
    get location() {
      throw new Error("Must not read server address");
    },
    open: (...args) => opened.push(args),
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    get() {
      throw new Error("Must not read platform");
    },
  });
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("Must not fetch diagnostics");
  });
  for (const language of [...languages, "PRIVATE"]) {
    const count = opened.length;
    const result = reportBug(language);
    assert.equal(opened.length, count + 1, "window.open must run before any await");
    assert.deepEqual(opened.at(-1), [buildBugReportUrl({ language }), "_blank", "noopener,noreferrer"]);
    await result;
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("browser summary/download never reads vault, secrets, addresses or raw errors; report uses noopener", async (t) => {
  const { getSupportSummary, reportBug, saveSupportBundle } = await import("./support.ts");
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    else delete globalThis.navigator;
  });
  const opened = [];
  globalThis.window = {
    location: { hostname: "private-server.example.invalid" },
    open: (...args) => opened.push(args),
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { platform: "MacIntel PRIVATE" },
  });
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "/api/version");
    return {
      ok: true,
      json: async () => ({ version: "private@example.invalid", name: "PRIVATE", notes: "PRIVATE" }),
    };
  });
  const summary = await getSupportSummary("ja");
  assert.equal(summary.os, "macOS");
  assert.equal(summary.mode, "remote");
  assert.equal(summary.serverVersion, "unknown");
  assert.ok(!JSON.stringify(summary).includes("PRIVATE"));
  await reportBug("ja");
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0].slice(1), ["_blank", "noopener,noreferrer"]);
  assert.ok(!opened[0][0].includes("private-server"));
  let savedBlob;
  t.mock.method(URL, "createObjectURL", (blob) => {
    savedBlob = blob;
    return "blob:test";
  });
  t.mock.method(URL, "revokeObjectURL", () => {});
  const link = {
    click() {
      this.clicked = true;
    },
  };
  globalThis.document = { createElement: () => link };
  assert.equal(await saveSupportBundle("ja"), true);
  assert.equal(link.download, "paintwarden-support.json");
  assert.equal(link.clicked, true);
  assert.deepEqual(JSON.parse(await savedBlob.text()), summary);
});

test("desktop support actions delegate only a validated language, never renderer supplied URLs or data", async (t) => {
  const { getSupportSummary, reportBug, saveSupportBundle } = await import("./support.ts");
  const previous = globalThis.window;
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const calls = [];
  globalThis.window = {
    paintwardenDesktop: {
      getSupportSummary: async (language) => {
        calls.push(["summary", language]);
        return { version: "1.0.0" };
      },
      openBugReport: async (language) => {
        calls.push(["report", language]);
        return true;
      },
      saveSupportBundle: async (language) => {
        calls.push(["save", language]);
        return false;
      },
    },
  };
  await getSupportSummary("PRIVATE");
  for (const language of [...languages, "https://evil.invalid/?token=PRIVATE"]) await reportBug(language);
  assert.equal(await saveSupportBundle("PRIVATE"), false);
  assert.deepEqual(calls, [
    ["summary", "en"],
    ...[...languages, "en"].map((language) => ["report", language]),
    ["save", "en"],
  ]);
});

test("browser support includes only redacted owner crash entries and tolerates denied/offline diagnostics", async (t) => {
  const { getSupportSummary, safeCrashEntries } = await import("./support.ts");
  const previous = globalThis.window;
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
    if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    else delete globalThis.navigator;
  });
  globalThis.window = { location: { hostname: "localhost" } };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Linux" } });
  const entry = {
    time: "2026-11-29T18:00:00.000Z",
    source: "client",
    appVersion: "1.0.0-beta.1",
    kind: "react",
    message: "error:details-omitted",
    stack: "token=PRIVATE",
    url: "/PRIVATE?setupCode=PRIVATE",
    userAgent: "PRIVATE",
    cookies: "pv_session=PRIVATE",
    headers: { authorization: "Bearer PRIVATE" },
    notes: "PRIVATE",
  };
  let status = 200;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/api/version") return Response.json({ version: "1.0.0-beta.1" });
    assert.equal(url, "/api/diagnostics/crash");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    if (status === 0) throw new Error("offline");
    return Response.json({ entries: [entry] }, { status });
  });
  const summary = await getSupportSummary("en");
  assert.equal(summary.crashEntries.length, 1);
  assert.equal(summary.crashEntries[0].stack, "[omitted]");
  assert.ok(!JSON.stringify(summary).includes("PRIVATE"));
  assert.equal(safeCrashEntries(Array(300).fill(entry)).length, 200);
  assert.deepEqual(
    safeCrashEntries([null, { ...entry, time: "PRIVATE" }, { ...entry, kind: "PRIVATE" }]),
    [],
  );
  const malicious = safeCrashEntries([{ ...entry, appVersion: "PRIVATE", message: "PRIVATE" }])[0];
  assert.equal(malicious.appVersion, "unknown");
  assert.equal(malicious.message, "[omitted]");
  for (status of [401, 403, 404, 0]) {
    const denied = await getSupportSummary("en");
    assert.equal(denied.crashEntries, undefined);
    assert.equal(denied.version, "1.0.0-beta.1");
  }
});
