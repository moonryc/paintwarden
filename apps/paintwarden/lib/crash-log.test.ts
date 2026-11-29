import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  CRASH_LOG_BYTES,
  CRASH_LOG_COPIES,
  CRASH_RECENT_ENTRIES,
  recentCrashes,
  writeCrash,
} from "./crash-log";

function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), "paintwarden-crashes-"));
  process.env.DATA_DIR = directory;
  return directory;
}

void test("local crash JSONL retains useful scrubbed details; recent export is fail-closed", () => {
  const directory = fixture();
  try {
    const error = new Error(
      "SQLITE_BUSY: Could not acquire database lock\nAuthorization: Bearer top-secret-value",
    );
    assert.equal(writeCrash("server", "startup", error), true);
    assert.equal(
      writeCrash("client", "react", {
        message: "Could not render component",
        stack: "TypeError: Could not render component\n at render (/Users/alice/app/ui.ts:12:3)",
        componentStack: "at PaintCard\nat CollectionScreen",
        url: "https://example.com/collection?token=secret#private",
        userAgent: "Mozilla/5.0 TestBrowser/1.0",
      }),
      true,
    );
    assert.equal(writeCrash("client", "invalid-kind", "error"), false);
    const raw = readFileSync(path.join(directory, "crash.log"), "utf8");
    assert.doesNotMatch(raw, /top-secret-value|alice|token=|#private|example.com/);
    const local = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, string>);
    assert.match(local[0].message, /Could not acquire database lock/);
    assert.match(local[0].stack, /crash-log.test.ts/);
    assert.match(local[1].stack, /~\/app\/ui.ts:12:3/);
    assert.equal(local[1].componentStack, "at PaintCard\nat CollectionScreen");
    assert.equal(local[1].url, "/collection");
    assert.equal(local[1].userAgent, "Mozilla/5.0 TestBrowser/1.0");
    const entries = recentCrashes();
    assert.equal(entries.length, 2);
    assert.equal(entries[0].message, "error:database-busy");
    assert.equal(entries[1].message, "error:details-omitted");
    for (const entry of entries) {
      assert.equal(entry.stack, "[omitted]");
      assert.equal(entry.url, "[omitted]");
      assert.equal(entry.userAgent, "[omitted]");
      assert.ok(Number.isFinite(Date.parse(entry.time)));
      assert.match(entry.appVersion, /^\d+\.\d+\.\d+/);
      assert.deepEqual(Object.keys(entry), [
        "time",
        "source",
        "appVersion",
        "kind",
        "message",
        "stack",
        "url",
        "userAgent",
      ]);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("rotation bounds disk storage to four files and recent reads to 200 redacted entries", () => {
  const directory = fixture();
  try {
    // Seed a full log to exercise every rotation without thousands of synchronous writes.
    for (let index = 0; index < CRASH_LOG_COPIES + 2; index++) {
      writeFileSync(path.join(directory, "crash.log"), " ".repeat(CRASH_LOG_BYTES));
      assert.equal(writeCrash("server", "startup", "failed"), true);
    }
    assert.deepEqual(readdirSync(directory).sort(), [
      "crash.log",
      "crash.log.1",
      "crash.log.2",
      "crash.log.3",
    ]);
    for (const file of readdirSync(directory))
      assert.ok(statSync(path.join(directory, file)).size <= CRASH_LOG_BYTES);
    for (let index = 0; index < CRASH_RECENT_ENTRIES + 10; index++)
      assert.equal(writeCrash("client", "error", "SQLITE_CORRUPT private vault"), true);
    assert.equal(recentCrashes().length, CRASH_RECENT_ENTRIES);
    assert.ok(recentCrashes().every((entry) => entry.message === "error:database-corrupt"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("reads reproject tampered logs and omit malformed, huge and unknown entries", () => {
  const directory = fixture();
  try {
    const base = {
      time: "2026-11-29T18:43:00.000Z",
      source: "client",
      appVersion: "1.0.0-beta.1",
      kind: "error",
      message: "private-vault",
      stack: "private-vault",
      url: "https://private-vault/?token=abc",
      userAgent: "private-vault",
      headers: { authorization: "private-vault" },
    };
    writeFileSync(
      path.join(directory, "crash.log"),
      [
        "not JSON private-vault",
        JSON.stringify({ ...base, time: "private-vault" }),
        JSON.stringify({ ...base, kind: "private-vault" }),
        JSON.stringify({ ...base, message: "private-vault".repeat(10000) }),
        JSON.stringify({ ...base, appVersion: "private-vault" }),
        JSON.stringify(base),
      ].join("\n") + "\n",
    );
    const entries = recentCrashes();
    assert.equal(entries.length, 2);
    assert.equal(entries[0].appVersion, "unknown");
    assert.doesNotMatch(JSON.stringify(entries), /private-vault|authorization|token/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("symlinked logs cannot read or overwrite an unrelated file, logging failure is nonfatal", () => {
  const directory = fixture();
  try {
    const other = path.join(directory, "private.txt");
    writeFileSync(other, "private-vault");
    symlinkSync(other, path.join(directory, "crash.log"));
    symlinkSync(other, path.join(directory, "crash.log.1"));
    assert.equal(writeCrash("server", "startup", new Error("failure")), false);
    assert.deepEqual(recentCrashes(), []);
    assert.equal(readFileSync(other, "utf8"), "private-vault");
    process.env.DATA_DIR = other;
    assert.equal(writeCrash("server", "startup", "failure"), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("uncaught exceptions and unhandled rejections synchronously log before normal fatal child exits", () => {
  const directory = fixture();
  try {
    const module = pathToFileURL(path.join(import.meta.dirname, "crash-log.ts")).href;
    for (const [code, kind] of [
      ['setImmediate(() => { throw new Error("SQLITE_BUSY private-vault"); })', "uncaughtException"],
      [
        'Promise.reject(new Error("SQLITE_BUSY private-vault")); setTimeout(() => {}, 10000)',
        "unhandledRejection",
      ],
    ]) {
      rmSync(path.join(directory, "crash.log"), { force: true });
      const child = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "--eval",
          `
        import { installFatalCrashLogging } from ${JSON.stringify(module)};
        installFatalCrashLogging(); installFatalCrashLogging();
        ${code};
      `,
        ],
        { env: { ...process.env, DATA_DIR: directory }, timeout: 5000, encoding: "utf8" },
      );
      assert.equal(child.error, undefined);
      assert.equal(child.status, 1, child.stderr);
      assert.match(child.stderr, /SQLITE_BUSY private-vault/, "Node's own fatal stderr remains intact");
      const entries = recentCrashes();
      assert.equal(entries.length, 1, "idempotent monitor installation");
      assert.equal(entries[0].source, "server");
      assert.equal(entries[0].kind, kind);
      assert.equal(entries[0].message, "error:database-busy");
      assert.match(readFileSync(path.join(directory, "crash.log"), "utf8"), /SQLITE_BUSY/);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("first-dependency prelude logs failures while evaluating later server dependencies", () => {
  const directory = fixture();
  try {
    const module = pathToFileURL(path.join(import.meta.dirname, "fatal-crash-log.ts")).href;
    const failure = path.join(directory, "failure.mjs");
    writeFileSync(failure, 'throw new Error("SQLITE_CORRUPT private-vault");');
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        `
      import ${JSON.stringify(module)};
      import ${JSON.stringify(pathToFileURL(failure).href)};
    `,
      ],
      { env: { ...process.env, DATA_DIR: directory }, timeout: 5000, encoding: "utf8" },
    );
    assert.equal(child.status, 1, child.stderr);
    assert.ok(existsSync(path.join(directory, "crash.log")));
    assert.equal(recentCrashes()[0].message, "error:database-corrupt");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
