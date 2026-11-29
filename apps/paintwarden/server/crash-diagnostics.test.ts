import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const directory = mkdtempSync(path.join(tmpdir(), "paintwarden-crash-api-"));
process.env.DATA_DIR = directory;
delete process.env.DATABASE_PATH;
process.env.HOST = "127.0.0.1";
delete process.env.PAINTWARDEN_DESKTOP;
delete process.env.PAINTWARDEN_TRUST_PROXY;
process.env.PAINTWARDEN_ALLOWED_HOSTS = "fixture.paintwarden.test";
const { routeApi } = await import("./api-router");
const { getSqlite } = await import("../db");
const { CLIENT_ADDRESS_HEADER } = await import("../lib/auth");
const { createCrashRateLimiter } = await import("../lib/crash-diagnostics");
const { markDesktopNetworkRequest } = await import("../lib/desktop-network");
const base = "http://127.0.0.1:3000";
const endpoint = "/api/diagnostics/crash";
let client = 0;
// Direct router tests deliberately supply the listener-only identity. The real HTTP
// listener overwrites this header, rather than trusting a client's submitted value.
function request(
  url = endpoint,
  method = "POST",
  body: unknown = { kind: "error", message: "fixture" },
  headers: HeadersInit = {},
) {
  const allHeaders = new Headers(headers);
  if (!allHeaders.has(CLIENT_ADDRESS_HEADER)) allHeaders.set(CLIENT_ADDRESS_HEADER, `fixture-${++client}`);
  if (body !== undefined && method !== "GET" && !allHeaders.has("content-type"))
    allHeaders.set("content-type", "application/json");
  return routeApi(
    new Request(url.startsWith("http") ? url : base + url, {
      method,
      headers: allHeaders,
      body: method === "GET" || body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

test("crash diagnostics is anonymous append-only with owner-only redacted reads", async (t) => {
  try {
    await t.test("accepts minimal reports before setup without exposing logs", async () => {
      const status = await request("/api/auth/status", "GET");
      assert.equal(status.status, 200);
      assert.equal((await status.json()).setupRequired, true);
      for (const kind of ["error", "unhandledrejection", "react"])
        assert.equal((await request(endpoint, "POST", { kind, message: "fixture" })).status, 200);
      assert.equal((await request(endpoint, "GET")).status, 401);
    });

    const setup = await request("/api/auth/setup", "POST", {
      username: "fixture-owner",
      password: "fixture password for crash tests",
    });
    assert.equal(setup.status, 200);
    const cookie = setup.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    assert.ok(cookie.startsWith("pv_session="));
    assert.equal(
      (await request("/api/auth/settings", "POST", { requireSignIn: true }, { cookie })).status,
      200,
    );

    await t.test("accepts anonymous reports while owner sign-in is enabled", async () => {
      assert.equal(
        (
          await request(endpoint, "POST", {
            kind: "error",
            message: "fixture",
            stack: "",
            url: "",
            userAgent: "",
          })
        ).status,
        200,
      );
      assert.equal((await request(endpoint, "GET")).status, 401);
      assert.equal(
        (await request(endpoint, "GET", undefined, { cookie: "pv_session=fixture-invalid" })).status,
        401,
      );
      const response = await request(endpoint, "GET", undefined, { cookie });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const payload = (await response.json()) as { entries: unknown[] };
      assert.deepEqual(Object.keys(payload), ["entries"]);
      assert.ok(Array.isArray(payload.entries));
      assert.equal(payload.entries.length, 4);
    });

    await t.test("strictly validates fields, types and caps", async () => {
      const valid = { kind: "error", message: "fixture" };
      for (const invalid of [
        null,
        [],
        "fixture",
        {},
        { kind: "error" },
        { message: "fixture" },
        { ...valid, kind: "unknown" },
        { ...valid, kind: "x".repeat(65) },
        { ...valid, message: 1 },
        { ...valid, unknown: "fixture" },
        { ...valid, stack: null },
        { ...valid, url: {} },
        { ...valid, userAgent: [] },
      ])
        assert.equal((await request(endpoint, "POST", invalid)).status, 400, JSON.stringify(invalid));
      for (const [field, limit] of Object.entries({
        message: 2048,
        stack: 8192,
        url: 2048,
        userAgent: 512,
        componentStack: 2048,
      })) {
        assert.equal(
          (await request(endpoint, "POST", { ...valid, [field]: "x".repeat(limit) })).status,
          200,
          field,
        );
        assert.equal(
          (await request(endpoint, "POST", { ...valid, [field]: "x".repeat(limit + 1) })).status,
          400,
          field,
        );
      }
      const malformed = new Request(base + endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", [CLIENT_ADDRESS_HEADER]: "malformed" },
        body: "{",
      });
      assert.equal((await routeApi(malformed)).status, 400);
    });

    await t.test("limits declared and streamed bodies to 16 KiB", async () => {
      const minimal = JSON.stringify({ kind: "error", message: "fixture" });
      const atLimit = minimal.padEnd(16 * 1024, " ");
      assert.equal(
        (
          await routeApi(
            new Request(base + endpoint, {
              method: "POST",
              headers: { "content-type": "application/json", [CLIENT_ADDRESS_HEADER]: "at-body-limit" },
              body: atLimit,
            }),
          )
        ).status,
        200,
      );
      const bytes = new TextEncoder().encode(
        JSON.stringify({ kind: "error", message: "x".repeat(16 * 1024) }),
      );
      assert.equal(
        (
          await routeApi(
            new Request(base + endpoint, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "content-length": String(bytes.length),
                [CLIENT_ADDRESS_HEADER]: "declared",
              },
              body: bytes,
            }),
          )
        ).status,
        413,
      );
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let offset = 0; offset < bytes.length; offset += 1024)
            controller.enqueue(bytes.slice(offset, offset + 1024));
          controller.close();
        },
      });
      const incoming = new Request(base + endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", [CLIENT_ADDRESS_HEADER]: "streamed" },
        body: stream,
        duplex: "half",
      } as RequestInit & { duplex: "half" });
      assert.equal(incoming.headers.has("content-length"), false);
      assert.equal((await routeApi(incoming)).status, 413);
    });

    await t.test("enforces origin and host restrictions even with sign-in enabled", async () => {
      assert.equal(
        (await request(endpoint, "POST", undefined, { origin: "https://attacker.invalid" })).status,
        403,
      );
      assert.equal(
        (await request(endpoint, "POST", undefined, { "sec-fetch-site": "cross-site" })).status,
        403,
      );
      assert.equal((await request("http://attacker.invalid:3000" + endpoint)).status, 403);
      for (const host of ["localhost", "127.0.0.2", "fixture.paintwarden.test"]) {
        const url = `http://${host}:3000`;
        assert.equal(
          (await request(url + endpoint, "POST", { kind: "error", message: "fixture" }, { origin: url }))
            .status,
          200,
          host,
        );
      }
      const desktop = new Request("http://desktop-fixture.invalid:3000" + endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", [CLIENT_ADDRESS_HEADER]: "desktop" },
        body: JSON.stringify({ kind: "react", message: "fixture" }),
      });
      markDesktopNetworkRequest(desktop);
      assert.equal((await routeApi(desktop)).status, 200);
      assert.equal(
        (await request(endpoint, "POST", { kind: "error", message: "fixture" }, { origin: base })).status,
        200,
      );
    });

    await t.test("rejects unsupported methods and content types", async () => {
      for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS"])
        assert.equal((await request(endpoint, method)).status, 405, method);
      assert.equal(
        (
          await request(
            endpoint,
            "POST",
            { kind: "error", message: "fixture" },
            { "content-type": "text/plain" },
          )
        ).status,
        415,
      );
    });

    await t.test("redacts sensitive persisted values and exposes only fail-closed entry JSON", async () => {
      const secrets = [
        "fixture-token-7a8b",
        "fixture_cookie_49",
        "fixture_sql_value_21",
        "/Users/fixture-owner/private-vault.sqlite",
        "fixture-private-query",
        "fixture-private-agent",
      ];
      assert.equal(
        (
          await request(endpoint, "POST", {
            kind: "react",
            message: `Fixture render failed\nAuthorization: Bearer ${secrets[0]} Cookie: pv_session=${secrets[1]} SELECT * FROM private WHERE token='${secrets[2]}'`,
            stack: `Error at ${secrets[3]}:12:8\n    at fixtureRender (https://fixture.invalid/assets/app.js?token=${secrets[0]})`,
            componentStack: "at FixturePanel (app.js:12:8)",
            url: `https://fixture.invalid/fixture-route?token=${secrets[4]}`,
            userAgent: secrets[5],
          })
        ).status,
        200,
      );
      const response = await request(endpoint, "GET", undefined, { cookie });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assert.ok(payload.entries.length > 0);
      const serialized = JSON.stringify(payload);
      const persisted = readFileSync(path.join(directory, "crash.log"), "utf8");
      for (const secret of [...secrets, "Authorization", "SELECT *", "pv_session="])
        assert.equal(serialized.includes(secret), false, secret);
      // Useful local diagnostics may retain scrubbed text/UA, but never credentials,
      // SQL values, private filesystem paths or URL query secrets.
      for (const secret of [...secrets.slice(0, 5), "SELECT *"])
        assert.equal(persisted.includes(secret), false, secret);
      const entry = JSON.parse(persisted.trim().split("\n").at(-1)!) as Record<string, string>;
      assert.match(entry.message, /Fixture render failed/);
      assert.match(entry.stack, /fixtureRender/);
      assert.match(entry.componentStack, /FixturePanel/);
      assert.equal(entry.url, "/fixture-route");
      assert.equal(entry.userAgent, secrets[5]);
    });

    await t.test("reading still requires the standard owner session when vault sign-in is off", async () => {
      assert.equal(
        (await request("/api/auth/settings", "POST", { requireSignIn: false }, { cookie })).status,
        200,
      );
      assert.equal((await request(endpoint, "GET")).status, 401);
      assert.equal((await request(endpoint, "GET", undefined, { cookie: "pv_session=invalid" })).status, 401);
      assert.equal((await request(endpoint, "GET", undefined, { cookie })).status, 200);
    });

    await t.test("router singleton enforces ten reports per client independently", async () => {
      for (let index = 0; index < 10; index++)
        assert.equal(
          (
            await request(
              endpoint,
              "POST",
              { kind: "error", message: "fixture" },
              { [CLIENT_ADDRESS_HEADER]: "rate-fixture" },
            )
          ).status,
          200,
        );
      const blocked = await request(
        endpoint,
        "POST",
        { kind: "error", message: "fixture" },
        { [CLIENT_ADDRESS_HEADER]: "rate-fixture", "x-forwarded-for": "192.0.2.99" },
      );
      assert.equal(blocked.status, 429);
      assert.equal(blocked.headers.get("retry-after"), "60");
      assert.equal((await request()).status, 200);
    });
  } finally {
    getSqlite().close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("crash limiter enforces per-client/global windows and bounded identity storage", () => {
  let now = 1_000;
  const perClient = createCrashRateLimiter(() => now);
  for (let index = 0; index < 10; index++) assert.equal(perClient.allow("one"), true);
  assert.equal(perClient.allow("one"), false);
  assert.equal(perClient.allow("two"), true);
  now += 59_999;
  assert.equal(perClient.allow("one"), false);
  now++;
  assert.equal(perClient.allow("one"), true);

  const global = createCrashRateLimiter(() => now);
  for (let index = 0; index < 100; index++) assert.equal(global.allow(`client-${index}`), true);
  assert.equal(global.allow("fresh-client"), false);
  now += 60_000;
  assert.equal(global.allow("fresh-client"), true);

  const bounded = createCrashRateLimiter(() => now);
  for (let index = 0; index < 1200; index++) {
    // Advance by windows so the global cap does not hide unbounded map growth.
    if (index % 100 === 0) now += 60_000;
    assert.equal(bounded.allow(`bounded-${index}`), true);
    assert.ok(bounded.trackedClients() <= 1024);
  }
  assert.equal(bounded.trackedClients(), 1024);
});
