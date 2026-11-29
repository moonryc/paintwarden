const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtemp, writeFile, readFile, symlink } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { unzipSync, strFromU8 } = require("fflate");
const {
  redactLog,
  createSupportBundle,
  supportSummary,
  buildBugReportUrl,
  allowedBugReportUrl,
  openBugReport,
} = require("./desktop-support.cjs");
const summary = {
  version: "1.0.0",
  os: "macOS",
  mode: "remote",
  language: "ja",
  serverVersion: "1.0.0",
  migrationState: "failed",
};

test("fixture redaction fails closed for every sensitive kind, including arbitrary vault content", async () => {
  const raw = await readFile(path.join(__dirname, "fixtures/support-sensitive.log"), "utf8");
  const output = redactLog(raw);
  for (const sensitive of [
    "SETUP-928384-secret",
    "correct-horse-secret",
    "scrypt",
    "privatehash",
    "SESSION-secret",
    "COOKIE-secret",
    "AUTH-secret",
    "PrivateOwner",
    "PrivateWindows",
    "PrivateLinux",
    "/Users/",
    "C:\\Users\\",
    "$HOME",
    "person-private@example.invalid",
    "PRIVATE",
    "Dragon Red",
    "Moon Knight",
    "army notes",
  ])
    assert.ok(!output.includes(sensitive), sensitive);
  assert.match(output, /startup:failed/);
  assert.match(output, /error:foreign-key/);
  assert.match(output, /error:details-omitted/);
  assert.equal(
    redactLog('PAINTWARDEN_STARTUP {"phase":"PRIVATE"}\nFutureSecret=unknown-format'),
    "[omitted]\n[omitted]\n",
  );
});

test("ZIP includes only known rotating logs and allowlisted summary; no files/vault/symlinks", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "pv-support-"));
  const raw = await readFile(path.join(__dirname, "fixtures/support-sensitive.log"), "utf8");
  await writeFile(path.join(directory, "vault-server.log"), raw);
  await writeFile(path.join(directory, "vault-server.log.1"), raw);
  await writeFile(path.join(directory, "vault-desktop.log"), raw);
  await writeFile(path.join(directory, "vault.sqlite"), "PRIVATE DATABASE");
  await symlink(path.join(directory, "vault.sqlite"), path.join(directory, "vault-server.log.2"));
  const files = unzipSync(
    await createSupportBundle(directory, {
      ...summary,
      notes: "PRIVATE",
      recentErrors: ["PRIVATE"],
      serverUrl: "PRIVATE",
    }),
  );
  assert.deepEqual(Object.keys(files).sort(), [
    "logs/vault-desktop.log",
    "logs/vault-server.log",
    "logs/vault-server.log.1",
    "summary.json",
  ]);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes("PRIVATE"));
  const json = JSON.parse(strFromU8(files["summary.json"]));
  assert.deepEqual(json.recentErrors, ["error:foreign-key", "error:details-omitted"]);
  assert.equal(json.serverVersion, "1.0.0");
});

test("summary and issue URL reject untrusted fields, tokens, paths, versions, locale strings", async () => {
  const safe = supportSummary({
    version: "person@example.com",
    os: "/Users/PRIVATE",
    mode: "remote",
    language: "PRIVATE",
    serverVersion: "https://PRIVATE",
    migrationState: "PRIVATE",
    recentErrors: ["PRIVATE"],
  });
  assert.deepEqual(safe, {
    version: "unknown",
    os: "Other",
    mode: "remote",
    language: "en",
    serverVersion: "unknown",
    migrationState: "idle",
    recentErrors: [],
  });
  const url = buildBugReportUrl(summary);
  assert.ok(allowedBugReportUrl(url));
  assert.equal(new URL(url).searchParams.get("os"), "macOS");
  let opened;
  await openBugReport(summary, async (value) => {
    opened = value;
  });
  assert.equal(opened, url);
  for (const bad of [
    url + "&logs=PRIVATE",
    url + "#PRIVATE",
    url.replace("github.com", "evil.invalid"),
    url.replace("https:", "http:"),
    url.replace("/issues/new", "/issues/new/"),
    url + "&mode=remote",
    url.replace("version=1.0.0", "version=PRIVATE"),
  ])
    assert.equal(allowedBugReportUrl(bad), false, bad);
});

test("structured desktop events retain only safe crash diagnostics", () => {
  const { PREFIX } = require("./desktop-crash.cjs");
  const output = redactLog(
    PREFIX +
      JSON.stringify({
        event: "child-process-gone",
        time: "2026-11-29T18:43:00.000Z",
        reason: "oom",
        processType: "GPU",
        exitCode: 137,
        name: "PRIVATE",
        url: "https://PRIVATE/?token=PRIVATE",
        stack: "PRIVATE",
      }) +
      "\n" +
      PREFIX +
      '{"event":"PRIVATE"}\n' +
      PREFIX +
      "not-json",
  );
  assert.match(output, /error:child-process-gone/);
  assert.match(output, /"reason":"oom"/);
  assert.match(output, /"processType":"GPU"/);
  assert.match(output, /"exitCode":137/);
  assert.ok(!output.includes("PRIVATE"));
  assert.ok(output.endsWith("[omitted]\n[omitted]\n"));
});

test("local ZIP includes reprojected persistent crash logs/rotations from DATA_DIR, never remote vault", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "pv-support-logs-"));
  const crashDirectory = await mkdtemp(path.join(os.tmpdir(), "pv-support-data-"));
  const entry = {
    time: "2026-11-29T18:43:00.000Z",
    source: "client",
    appVersion: "1.0.0-beta.1",
    kind: "react",
    message: "PRIVATE token=PRIVATE",
    stack: "/Users/PRIVATE/vault SECRET",
    componentStack: "at PrivateVault (PRIVATE)",
    url: "https://PRIVATE/#PRIVATE?token=SECRET",
    userAgent: "PRIVATE",
    extra: "PRIVATE",
  };
  await writeFile(path.join(crashDirectory, "crash.log"), JSON.stringify(entry) + "\nnot-json");
  await writeFile(
    path.join(crashDirectory, "crash.log.1"),
    JSON.stringify({
      ...entry,
      source: "server",
      kind: "uncaughtException",
      message: "error:database-busy",
    }),
  );
  await writeFile(path.join(crashDirectory, "vault.sqlite"), "PRIVATE DATABASE");
  await symlink(path.join(crashDirectory, "vault.sqlite"), path.join(crashDirectory, "crash.log.2"));
  await writeFile(path.join(crashDirectory, "crash.log.3"), JSON.stringify({ ...entry, kind: "PRIVATE" }));
  // The same basename in the logs directory is not the bundled server's persistent log.
  await writeFile(path.join(directory, "crash.log"), "PRIVATE WRONG DIRECTORY");
  const local = unzipSync(
    await createSupportBundle(directory, { ...summary, mode: "local" }, { crashDirectory }),
  );
  assert.deepEqual(Object.keys(local).sort(), [
    "logs/crash.log",
    "logs/crash.log.1",
    "logs/crash.log.3",
    "summary.json",
  ]);
  for (const bytes of Object.values(local)) {
    assert.ok(!strFromU8(bytes).includes("PRIVATE"));
    assert.ok(!strFromU8(bytes).includes("SECRET"));
  }
  const current = strFromU8(local["logs/crash.log"]).trim().split("\n");
  assert.deepEqual(JSON.parse(current[0]), {
    time: entry.time,
    source: "client",
    appVersion: "1.0.0-beta.1",
    kind: "react",
    message: "error:details-omitted",
    stack: "[omitted]",
    url: "[omitted]",
    userAgent: "[omitted]",
  });
  assert.equal(current[1], "[omitted]");
  assert.match(strFromU8(local["logs/crash.log.1"]), /error:database-busy/);
  assert.equal(strFromU8(local["logs/crash.log.3"]), "[omitted]\n");
  const remote = unzipSync(await createSupportBundle(directory, summary, { crashDirectory }));
  assert.deepEqual(Object.keys(remote), ["summary.json"]);
});

test("persistent crash reprojection rejects unknown schema, unsafe metadata and prototype keys", () => {
  const { redactCrashLog } = require("./desktop-log-redaction.cjs");
  const event = {
    time: "2026-11-29T18:43:00.000Z",
    source: "server",
    kind: "startup",
    appVersion: "PRIVATE",
    message: "PRIVATE",
    stack: "PRIVATE",
    url: "PRIVATE",
    userAgent: "PRIVATE",
  };
  const output = redactCrashLog(
    [
      JSON.stringify(event),
      JSON.stringify({ ...event, source: "__proto__" }),
      JSON.stringify({ ...event, source: ["server"] }),
      JSON.stringify({ ...event, time: "PRIVATE" }),
      JSON.stringify({ ...event, kind: "PRIVATE" }),
      "null",
    ].join("\n"),
  );
  assert.ok(!output.includes("PRIVATE"));
  assert.equal(JSON.parse(output.split("\n")[0]).appVersion, "unknown");
  assert.equal(output.split("\n").filter((line) => line === "[omitted]").length, 5);
  const rawMessage = JSON.parse(
    redactCrashLog(
      JSON.stringify({
        ...event,
        appVersion: ["1.0.0"],
        message: "SQLITE_BUSY: PRIVATE vault locked",
      }),
    ),
  );
  assert.equal(rawMessage.message, "error:database-busy");
  assert.equal(rawMessage.appVersion, "unknown");
  assert.ok(!JSON.stringify(rawMessage).includes("PRIVATE"));
});
