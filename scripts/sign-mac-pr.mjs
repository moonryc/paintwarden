import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Electron Builder skips PR signing by design. This separate CI-only operation
// uses the same inside-out signer and entitlements as the unsigned Mac build;
// it never looks up a signing identity or notarizes an artifact.
assert.equal(process.platform, "darwin", "macOS is required");
assert.equal(process.env.GITHUB_ACTIONS, "true", "GitHub Actions is required");
assert.equal(process.env.GITHUB_EVENT_NAME, "pull_request", "PR event is required");
assert.equal(process.argv.length, 3, "Provide exactly one app path");
assert.ok(process.argv[2].endsWith(".app"), "Expected an app bundle");

const electronDir = fileURLToPath(new URL("../apps/paintwarden-electron/", import.meta.url));
const require = createRequire(path.join(electronDir, "package.json"));
const { signAsync } = require("@electron/osx-sign");
const { build } = require("./package.json");
const app = path.resolve(process.argv[2]);
await signAsync({
  app,
  platform: "darwin",
  identity: "-",
  identityValidation: false,
  optionsForFile: (file) => ({
    entitlements: path.resolve(
      electronDir,
      file === app ? build.mac.entitlements : build.mac.entitlementsInherit,
    ),
    hardenedRuntime: build.mac.hardenedRuntime,
  }),
});
