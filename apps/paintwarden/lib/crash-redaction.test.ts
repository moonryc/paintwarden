import assert from "node:assert/strict";
import test from "node:test";

import { scrubCrashPath, scrubCrashText } from "./crash-redaction";

void test("local secret scrubber retains useful errors and frames while removing credential formats", () => {
  const jwt = [
    Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
    Buffer.from(JSON.stringify({ email: "alice.private@example.test" })).toString("base64url"),
    "signatureValue",
  ].join(".");
  const fixtures = [
    "Authorization: Bearer super-secret-value",
    "Bearer super-secret-value",
    "Cookie: pv_session=super-secret-value; other=also-secret",
    "Set-Cookie: pv_session=super-secret-value; HttpOnly",
    'password: "super secret value"',
    '{"password_hash":"super-secret-value"}',
    "password super-secret-value",
    "token super-secret-value",
    "setup code is super-secret-value",
    "setup_code=super-secret-value",
    "api-key: super-secret-value",
    "Contact alice.private@example.test",
    "session 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "setup 0123456789abcdef0123",
    `JWT ${jwt}`,
    "blob ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/==",
    "row 12345678-1234-abcd-9876-0123456789ab",
    "SELECT name, notes FROM miniatures WHERE title='private miniature'",
    "INSERT INTO miniatures VALUES ('private miniature')",
    "INSERT OR REPLACE INTO miniatures VALUES ('private miniature')",
    "REPLACE INTO miniatures VALUES ('private miniature')",
    "UPDATE \"miniatures\" SET title='private miniature'",
    "UPDATE `main`.`miniatures` SET title='private miniature'",
  ];
  for (const fixture of fixtures) {
    const result = scrubCrashText(
      `TypeError: Could not render card\n${fixture}\n at render (app.ts:12:3)`,
      8192,
    );
    assert.match(result, /Could not render card/);
    assert.match(result, /app.ts:12:3/);
    assert.equal(result.includes(jwt), false);
    assert.doesNotMatch(
      result,
      /super-secret-value|super secret value|also-secret|alice.private|0123456789abcdef|signatureValue|ABCDEFGHIJKLMNOPQRSTUVWXYZ|12345678-1234|private miniature/,
    );
  }
});

void test("scrubber shortens home paths and strips embedded URL credentials/query/fragments", () => {
  const result = scrubCrashText(
    [
      " at render (/Users/alice/app/card.ts:12:3)",
      " at render (/home/alice/app/card.ts:12:3)",
      " at render (C:\\Users\\Alice\\app\\card.ts:12:3)",
      " at https://alice:password@example.test/card.ts?token=super-secret-value#private:12:3",
      " at file:///Users/alice/app/card.ts?token=super-secret-value",
    ].join("\n"),
    8192,
  );
  assert.match(result, /~\/app\/card.ts:12:3/);
  assert.match(result, /~\\app\\card.ts:12:3/);
  assert.match(result, /\[origin\]\/card.ts/);
  assert.doesNotMatch(result, /alice|Alice|example.test|password|token|super-secret|#private/);
});

void test("path field stores only scrubbed pathname, never origin/query/fragment", () => {
  assert.equal(
    scrubCrashPath("https://user:pass@example.test/collection?token=secret#notes", 2048),
    "/collection",
  );
  assert.equal(scrubCrashPath("/collection?token=secret#notes", 2048), "/collection");
  assert.equal(scrubCrashPath("/users/alice%40example.test", 2048), "/users/[email]");
  assert.equal(scrubCrashPath("//example.test/collection?secret=1", 2048), "/collection");
  assert.equal(scrubCrashPath("/bad%ZZ", 2048), "[path omitted]");
});

void test("text and path processing is bounded and omits controls/nonstring objects", () => {
  assert.equal(scrubCrashText("x".repeat(100_000), 2048).length <= 2048, true);
  assert.equal(scrubCrashText("a\0b\u0007c\nd", 2048), "abc\nd");
  assert.equal(scrubCrashText({ password: "never stringify" }, 2048), "");
  assert.equal(scrubCrashText(undefined, 2048), "");
  assert.equal(scrubCrashPath({ token: "never stringify" }, 2048), "");
});
