import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Dependency-free source/config contracts; no site or installer builds.
// node --test apps/paintwarden-site/tests/download-requirements.test.mjs
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (path) => readFileSync(resolve(root, path), "utf8");
const desktop = JSON.parse(read("apps/paintwarden-electron/package.json"));
const page = read("apps/paintwarden-site/src/site/pages/DownloadPage.tsx");
const keys = [
  "download.macRequirements",
  "download.macInstallers",
  "download.windowsRequirements",
  "download.windowsInstallers",
  "download.linuxRequirements",
];
const english = JSON.parse(read("packages/paint-i18n/locales/en/site.json"));

test("download claims match the reviewed Electron and builder packaging", () => {
  // Recheck first-party OS/installer documentation when either dependency changes.
  assert.equal(desktop.devDependencies.electron, "45.1.0", "review minimum OS for the new Electron");
  assert.equal(desktop.devDependencies["electron-builder"], "26.18.1", "review NSIS defaults");
  assert.deepEqual(desktop.build.mac.target, [
    { target: "dmg", arch: ["arm64"] },
    { target: "zip", arch: ["arm64"] },
  ]);
  assert.deepEqual(desktop.build.win.target, ["nsis"]);
  assert.equal(desktop.build.nsis.oneClick ?? true, true);
  assert.equal(desktop.build.nsis.perMachine ?? false, false);
  assert.equal(desktop.build.nsis.allowToChangeInstallationDirectory ?? false, false);
  assert.equal(desktop.build.nsis.script, undefined);
  assert.equal(desktop.build.nsis.include, undefined);
  for (const file of ["installer.nsh", "installer.nsi"]) {
    assert.equal(existsSync(resolve(root, "apps/paintwarden-electron/build", file)), false);
  }
  const builder = read("apps/paintwarden-electron/electron-builder.cjs");
  assert.match(builder, /\.\.\.build,/);
  assert.doesNotMatch(builder, /\bnsis\s*:/, "NSIS override needs copy review");
  const release = read(".github/workflows/release.yml");
  assert.match(release, /os: \[macos-latest, windows-2022\]/);
  assert.match(release, /npm run dist --workspace paintwarden-electron -- --publish never/);
  assert.doesNotMatch(release, /--(?:arm64|ia32|x64|arch)\b/);
});

test("cards show simple requirements and installer copy without redundant technical detail", () => {
  for (const key of keys) assert.ok(page.includes(`t("${key}")`), key);
  assert.match(page, /\{item\.requirements\}/);
  assert.match(page, /\{item\.installers\}/);
  assert.equal(
    english[keys[0]],
    "Requires macOS 13 Ventura or later on an Apple silicon Mac (M1 or newer). Intel Macs aren't supported.",
  );
  assert.equal(
    english[keys[1]],
    "Open the DMG and drag Paintwarden to Applications. A ZIP is also available.",
  );
  assert.equal(english[keys[2]], "Requires Windows 10 or later (64-bit).");
  assert.equal(
    english[keys[3]],
    "One-click installer for your user account; no administrator rights needed.",
  );
  assert.equal(
    english[keys[4]],
    "Linux: there's no desktop download yet. Use the self-hosted web version (Docker) instead.",
  );
  assert.doesNotMatch(
    page,
    /item\.detail|download\.builtForAppleSiliconMacs|download\.installABuildMadeForWindowsOnAWindowsMachine/,
  );
  const platformCards = page.slice(page.indexOf("const platforms"), page.indexOf("const commands"));
  assert.doesNotMatch(platformCards, /Linux/, "no fake Linux download card");
  const desktopPanel = page.slice(
    page.indexOf("function DesktopPanel"),
    page.indexOf("function ServerPanel"),
  );
  assert.match(desktopPanel, /t\("download\.linuxRequirements"\)/);
});

test("every site locale supplies all five new strings without copying English", () => {
  const locales = readdirSync(resolve(root, "packages/paint-i18n/locales")).filter(
    (language) => !language.startsWith("."),
  );
  assert.equal(locales.length, 13);
  for (const language of locales) {
    const messages = JSON.parse(read(`packages/paint-i18n/locales/${language}/site.json`));
    for (const key of keys) {
      assert.equal(typeof messages[key], "string", `${language}: ${key}`);
      assert.ok(messages[key].trim(), `${language}: ${key}`);
      if (language !== "en") assert.notEqual(messages[key], english[key], `${language}: ${key}`);
    }
    for (const term of ["macOS 13", "M1", "Intel"]) assert.ok(messages[keys[0]].includes(term), language);
    for (const term of ["DMG", "ZIP"]) assert.ok(messages[keys[1]].includes(term), language);
    for (const term of ["Windows 10", "64"]) assert.ok(messages[keys[2]].includes(term), language);
    for (const term of ["Linux", "Docker"]) {
      assert.ok(messages[keys[4]].includes(term), language);
    }
  }
});

test("requirements stay in the desktop panel behind the unchanged release gate", async () => {
  const source = read("apps/paintwarden-site/src/site/links.ts");
  for (const value of [undefined, "", "false", "TRUE", "1", "true"]) {
    const transformed = source.replace(
      "import.meta.env.PUBLIC_RELEASES_AVAILABLE",
      JSON.stringify(value) ?? "undefined",
    );
    const module = await import(`data:text/javascript,${encodeURIComponent(transformed)}`);
    assert.equal(module.releasesAvailable, value === "true");
  }
  const gate = page.slice(page.indexOf("if (!releasesAvailable)"), page.indexOf("<DesktopPanel />"));
  const privateBranch = gate.slice(0, gate.indexOf("\n  return ("));
  assert.match(privateBranch, /download\.comingSoon/);
  assert.doesNotMatch(privateBranch, /<DesktopPanel|platforms\(|item\.requirements|href=\{releases\}/);
  assert.match(gate, /return \(/);
  assert.match(page, /hidden=\{choice !== "desktop"\}/);
});
