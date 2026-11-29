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

test("summary rejects untrusted fields, tokens, paths, versions, locale strings", () => {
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
});

test("bug-report navigation sends only a validated language for all supported locales", async () => {
  const languages = [
    "en",
    "es",
    "fr",
    "de",
    "it",
    "pt-BR",
    "nl",
    "pl",
    "ru",
    "ja",
    "ko",
    "zh-Hans",
    "zh-Hant",
  ];
  for (const language of [...languages, "PRIVATE", "en&token=PRIVATE", "EN", "", null, undefined]) {
    const input = {
      ...summary,
      language,
      version: "PRIVATE",
      os: "PRIVATE",
      mode: "PRIVATE",
      notes: "PRIVATE",
      recentErrors: ["PRIVATE"],
      crashEntries: [{ stack: "PRIVATE" }],
    };
    const url = `https://paintwarden.com/report-a-bug/?lang=${languages.includes(language) ? language : "en"}`;
    assert.equal(buildBugReportUrl(input), url);
    assert.ok(allowedBugReportUrl(url));
    const calls = [];
    assert.equal(await openBugReport(input, async (...args) => calls.push(args)), true);
    assert.deepEqual(calls, [[url]]);
    assert.ok(!url.includes("PRIVATE"));
  }
});

test("bug-report allowlist rejects malicious, noncanonical, extra and diagnostic URLs", () => {
  const url = buildBugReportUrl(summary);
  for (const bad of [
    url + "&logs=PRIVATE",
    url + "&version=1.0.0",
    url + "&os=macOS&mode=remote&language=ja",
    url + "&template=bug_report.yml",
    url + "&lang=en",
    url + "&lang=ja",
    url + "&",
    url + "#PRIVATE",
    url + "#",
    url.replace("paintwarden.com", "evil.invalid"),
    url.replace("paintwarden.com", "paintwarden.com.evil.invalid"),
    url.replace("paintwarden.com", "paintwarden.com@evil.invalid"),
    url.replace("paintwarden.com", "user:password@paintwarden.com"),
    url.replace("paintwarden.com", "PAINTWARDEN.com"),
    url.replace("paintwarden.com", "paintwarden.com:443"),
    url.replace("paintwarden.com", "paintwarden.com:444"),
    url.replace("https:", "http:"),
    url.replace("https:", "javascript:"),
    url.replace("https:", "file:"),
    url.replace("https:", ""),
    url.replace("/report-a-bug/", "/report-a-bug"),
    url.replace("/report-a-bug/", "/report-a-bug/extra/"),
    url.replace("/report-a-bug/", "/other/../report-a-bug/"),
    url.replace("lang=ja", "lang=PRIVATE"),
    url.replace("lang=ja", "lang=JA"),
    url.replace("lang=ja", "lang="),
    url.replace("lang=ja", "language=ja"),
    url.replace("lang=ja", "%6cang=ja"),
    url.replace("lang=ja", "lang=%6aa"),
    url.replace("lang=ja", ""),
    "https://github.com/moonryc/paintwarden/issues/new?template=bug_report.yml",
    " " + url,
    url + "\n",
    null,
    undefined,
    {},
    new URL(url),
  ])
    assert.equal(allowedBugReportUrl(bad), false, String(bad));
});

test("bug-report external browser errors propagate to the caller", async () => {
  await assert.rejects(
    openBugReport(summary, async () => {
      throw new Error("Cannot open");
    }),
    /Cannot open/,
  );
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
