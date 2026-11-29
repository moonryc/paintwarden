import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import Database from "better-sqlite3";

const directory = mkdtempSync(path.join(tmpdir(), "paintwarden-beta-features-"));
process.env.DATA_DIR = directory;
process.env.DATABASE_PATH = path.join(directory, "vault.sqlite");
process.env.HOST = "127.0.0.1";
delete process.env.PAINTWARDEN_REQUIRE_SETUP_CODE;
const { routeApi } = await import("./api-router.ts");
const { getSqlite } = await import("../db/index.ts");
const { markDesktopNetworkRequest } = await import("../lib/desktop-network.ts");
const { testId } = await import("../lib/test-ids.ts");
const base = "http://127.0.0.1:3000";
const endpoint = "/api/auth/beta-features";
const request = (url: string, body?: unknown, headers: HeadersInit = {}) =>
  routeApi(
    new Request(base + url, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
const status = async () => (await request("/api/auth/status")).json() as Promise<{ betaFeatures: boolean }>;

void test("beta visibility preference is persistent, authorized and never removes feature data", async (t) => {
  const sqlite = getSqlite();
  try {
    assert.equal((await status()).betaFeatures, false, "A vault without an owner defaults off");
    assert.equal((await request(endpoint, { betaFeatures: true })).status, 428);
    const setup = await request("/api/auth/setup", {
      username: "owner",
      password: "a secure owner password",
    });
    assert.equal(setup.status, 200);
    const token = (await setup.json()).token as string;
    const bearer = { authorization: `Bearer ${token}` };
    const cookie = { cookie: `pv_session=${token}` };
    assert.equal((await status()).betaFeatures, false, "New owners default off");

    // Existing beta data must survive both directions of this visibility-only preference.
    sqlite
      .prepare("INSERT INTO color_schemes (id, name, created_at) VALUES (?, 'Scheme', 1)")
      .run(testId("scheme"));
    sqlite
      .prepare("INSERT INTO miniature_templates (id, name, created_at) VALUES (?, 'Template', 1)")
      .run(testId("template"));
    sqlite
      .prepare("INSERT INTO miniatures (id, title, status, created_at) VALUES (?, 'Mini', 'OWNED', 1)")
      .run(testId("mini"));
    sqlite
      .prepare("INSERT INTO paint_catalog (id, brand, range, name) VALUES (?, 'Brand', 'Range', 'Paint')")
      .run(testId("paint"));
    sqlite
      .prepare(
        "INSERT INTO paint_substitutions (id, target_paint_id, name, created_at) VALUES (?, ?, 'Substitution', 1)",
      )
      .run(testId("substitution"), testId("paint"));
    const tables = sqlite
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('vault_account', '__drizzle_migrations') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .pluck()
      .all() as string[];
    const featureData = () =>
      tables.map((table) => [table, sqlite.prepare(`SELECT * FROM "${table}"`).all()]);
    const before = featureData();

    await t.test("sign-in-required vaults refuse missing, forged and expired sessions", async () => {
      assert.equal((await request(endpoint, { betaFeatures: true })).status, 401);
      assert.equal(
        (await request(endpoint, { betaFeatures: true }, { authorization: `Bearer ${"f".repeat(64)}` }))
          .status,
        401,
      );
      sqlite
        .prepare("INSERT INTO vault_sessions (token_hash, expires_at) VALUES (?, 0)")
        .run(createHash("sha256").update("0".repeat(64)).digest("hex"));
      assert.equal(
        (await request(endpoint, { betaFeatures: true }, { cookie: `pv_session=${"0".repeat(64)}` })).status,
        401,
      );
      sqlite.prepare("DELETE FROM vault_sessions WHERE expires_at = 0").run();
      assert.equal((await status()).betaFeatures, false);
    });

    await t.test("bearer and cookie writes persist as a boolean without changing feature rows", async () => {
      for (const betaFeatures of [true, true, false, false, true]) {
        const response = await request(endpoint, { betaFeatures }, betaFeatures ? bearer : cookie);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.deepEqual(await response.json(), { ok: true, betaFeatures });
        assert.equal((await status()).betaFeatures, betaFeatures);
        const reopened = new Database(process.env.DATABASE_PATH, { readonly: true });
        try {
          assert.equal(
            reopened.prepare("SELECT beta_features FROM vault_account").pluck().get(),
            betaFeatures ? 1 : 0,
          );
        } finally {
          reopened.close();
        }
        assert.deepEqual(featureData(), before);
      }
    });

    await t.test(
      "invalid JSON, non-boolean values and oversized bodies do not change the preference",
      async () => {
        for (const body of [
          {},
          { betaFeatures: null },
          { betaFeatures: "false" },
          { betaFeatures: 0 },
          { betaFeatures: 1 },
          { betaFeatures: [] },
          { betaFeatures: {} },
          null,
          [],
          true,
          "true",
        ]) {
          assert.equal((await request(endpoint, body, bearer)).status, 400);
        }
        const malformed = await routeApi(
          new Request(base + endpoint, { method: "POST", headers: bearer, body: "{" }),
        );
        assert.equal(malformed.status, 400);
        assert.equal(
          (await request(endpoint, { betaFeatures: false, padding: "x".repeat(17 * 1024) }, bearer)).status,
          413,
        );
        assert.equal((await status()).betaFeatures, true);
        assert.deepEqual(featureData(), before);
      },
    );

    await t.test("same-origin and host protections also apply to this auth-prefixed mutation", async () => {
      assert.equal(
        (await request(endpoint, { betaFeatures: false }, { ...cookie, origin: "https://attacker.example" }))
          .status,
        403,
      );
      assert.equal(
        (await request(endpoint, { betaFeatures: true }, { ...cookie, origin: base })).status,
        200,
      );
      assert.equal((await request("/api/auth/settings", { requireSignIn: false }, bearer)).status, 200);
      const rebinding = await routeApi(
        new Request("http://rebind.example" + endpoint, {
          method: "POST",
          body: JSON.stringify({ betaFeatures: false }),
        }),
      );
      assert.equal(rebinding.status, 403);
      assert.equal((await status()).betaFeatures, true);
    });

    await t.test(
      "sign-in-off local vaults can write, but desktop network access still needs a session",
      async () => {
        assert.equal((await request(endpoint, { betaFeatures: false })).status, 200);
        assert.equal((await status()).betaFeatures, false);
        const networkRequest = new Request(base + endpoint, {
          method: "POST",
          body: JSON.stringify({ betaFeatures: true }),
        });
        markDesktopNetworkRequest(networkRequest);
        assert.equal((await routeApi(networkRequest)).status, 401);
        assert.equal((await status()).betaFeatures, false);
        assert.equal((await request(endpoint, { betaFeatures: true })).status, 200);
        assert.deepEqual(featureData(), before);
      },
    );
    assert.equal((await request("/api/auth/status")).headers.get("cache-control"), "no-store");
    assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  } finally {
    sqlite.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
