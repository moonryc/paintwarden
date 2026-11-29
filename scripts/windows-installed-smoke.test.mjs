import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertCleanSnapshot,
  assertInstalledSnapshot,
  assertOwnedInstallation,
  assertRemovedSnapshot,
  installerConfiguration,
  profileManifest,
  sameWindowsPath,
  sha256,
  snapshotScript,
  startProcessScript,
  uninstallExecutable,
} from "./windows-installed-smoke.mjs";

const config = installerConfiguration({
  name: "paintwarden-electron",
  build: {
    appId: "com.moonryc.paintwarden",
    productName: "Paintwarden",
    nsis: { shortcutName: "Paintwarden", uninstallDisplayName: "Paintwarden" },
  },
});
const installDirectory = "C:\\Users\\CI Runner\\AppData\\Local\\Programs\\paintwarden-electron";
const uninstaller = `${installDirectory}\\Uninstall Paintwarden.exe`;
function installed() {
  return {
    installDirectory,
    executable: `${installDirectory}\\Paintwarden.exe`,
    uninstaller,
    directoryExists: true,
    executableExists: true,
    uninstallerExists: true,
    shortcutExists: true,
    desktopShortcutExists: true,
    shortcutTarget: `${installDirectory}\\Paintwarden.exe`,
    entries: [
      {
        hive: "CurrentUser",
        displayName: "Paintwarden",
        uninstallString: `"${uninstaller}" /currentuser`,
        quietUninstallString: `"${uninstaller}" /currentuser /S`,
      },
    ],
    registrations: [{ hive: "CurrentUser", installLocation: installDirectory }],
  };
}
function absent() {
  return {
    ...installed(),
    directoryExists: false,
    executableExists: false,
    uninstallerExists: false,
    shortcutExists: false,
    desktopShortcutExists: false,
    entries: [],
    registrations: [],
  };
}

test("NSIS default one-click directory uses package name, not product filename", () => {
  assert.equal(config.directoryName, "paintwarden-electron");
  assert.equal(config.executableName, "Paintwarden.exe");
  assert.equal(config.uninstallerName, "Uninstall Paintwarden.exe");
  // Cross-checked with electron-builder's builder-util-runtime UUID.v5.
  assert.equal(config.guid, "5ae3791c-7e2b-599f-9ea6-3e50c614e8bb");
  assert.deepEqual(
    installerConfiguration({
      name: "fixture",
      build: { appId: "fixture.id", productName: "Fixture App", nsis: { oneClick: false } },
    }).directoryName,
    "Fixture App",
  );
  assert.throws(() =>
    installerConfiguration({
      name: "fixture",
      build: { appId: "fixture.id", productName: "Fixture", nsis: { perMachine: true } },
    }),
  );
  assert.throws(() =>
    installerConfiguration({ name: "../unsafe", build: { appId: "fixture.id", productName: "Fixture" } }),
  );
});

test("Windows path comparisons are portable and case-insensitive", () => {
  assert.equal(sameWindowsPath("C:/Users/CI Runner/App", "c:\\users\\CI Runner\\app"), true);
  assert.equal(sameWindowsPath("C:\\app-evil", "C:\\app"), false);
  assert.equal(sameWindowsPath(undefined, "C:\\app"), false);
});

test("uninstall parser accepts only quoted per-user NSIS commands", () => {
  assert.equal(uninstallExecutable(`"${uninstaller}" /currentuser`), uninstaller);
  assert.equal(uninstallExecutable(`"${uninstaller}" /currentuser /S`), uninstaller);
  for (const command of [
    uninstaller,
    `"${uninstaller}" /allusers /S`,
    `"${uninstaller}" /currentuser /S --delete-app-data`,
    `cmd /c "${uninstaller}" /currentuser`,
    `"${uninstaller}" /currentuser; Remove-Item C:\\`,
    `"${uninstaller}" /currentuser\n/S`,
    `"${uninstaller}" /currentuser\n`,
  ])
    assert.throws(() => uninstallExecutable(command));
});

test("preflight refuses every existing install, registry entry or shortcut", () => {
  assertCleanSnapshot(absent());
  for (const field of ["directoryExists", "shortcutExists", "desktopShortcutExists"])
    assert.throws(() => assertCleanSnapshot({ ...absent(), [field]: true }));
  for (const field of ["entries", "registrations"])
    assert.throws(() => assertCleanSnapshot({ ...absent(), [field]: [{}] }));
});

test("installed evidence validates executable, HKCU entry, location and shortcut target", () => {
  assertInstalledSnapshot(installed(), config);
  for (const field of ["directoryExists", "executableExists", "uninstallerExists", "shortcutExists"])
    assert.throws(() => assertInstalledSnapshot({ ...installed(), [field]: false }, config));
  assert.throws(() =>
    assertInstalledSnapshot({ ...installed(), shortcutTarget: "C:\\other\\Paintwarden.exe" }, config),
  );
  assert.throws(() =>
    assertInstalledSnapshot(
      { ...installed(), entries: [{ ...installed().entries[0], displayName: "Other app" }] },
      config,
    ),
  );
});

test("cleanup refuses machine-wide, redirected or malformed uninstall registrations", () => {
  assertOwnedInstallation(installed());
  for (const change of [
    { hive: "LocalMachine" },
    { uninstallString: '"C:\\Other App\\uninstall.exe" /currentuser' },
    { quietUninstallString: '"C:\\Other App\\uninstall.exe" /currentuser /S' },
    { quietUninstallString: `"${uninstaller}" /currentuser` },
    { uninstallString: `"${uninstaller}" /allusers` },
  ])
    assert.throws(() =>
      assertOwnedInstallation({ ...installed(), entries: [{ ...installed().entries[0], ...change }] }),
    );
  assert.throws(() => assertOwnedInstallation({ ...installed(), entries: [] }));
  assert.throws(() => assertOwnedInstallation({ ...installed(), registrations: [] }));
  assert.throws(() =>
    assertOwnedInstallation({
      ...installed(),
      registrations: [{ hive: "CurrentUser", installLocation: "C:\\Other App" }],
    }),
  );
  assert.throws(() =>
    assertOwnedInstallation({
      ...installed(),
      registrations: [{ hive: "LocalMachine", installLocation: installDirectory }],
    }),
  );
});

test("uninstall evidence rejects leftover executable, directory, shortcut or registrations", () => {
  assertRemovedSnapshot(absent());
  for (const field of [
    "directoryExists",
    "executableExists",
    "uninstallerExists",
    "shortcutExists",
    "desktopShortcutExists",
  ])
    assert.throws(() => assertRemovedSnapshot({ ...absent(), [field]: true }));
  for (const field of ["entries", "registrations"])
    assert.throws(() => assertRemovedSnapshot({ ...absent(), [field]: [{}] }));
});

test("PowerShell uses payload data, both registry views and waited per-user processes", () => {
  assert.match(startProcessScript, /Start-Process -FilePath \$p\.executable -ArgumentList \$p\.arguments/);
  assert.match(startProcessScript, /-Wait -PassThru/);
  assert.match(startProcessScript, /FromBase64String\(\$env:PAINTWARDEN_INSTALLER_PAYLOAD\)/);
  assert.doesNotMatch(startProcessScript, /Invoke-Expression|iex\b/i);
  assert.match(snapshotScript, /'CurrentUser', 'LocalMachine'/);
  assert.match(snapshotScript, /'Registry64', 'Registry32'/);
  assert.match(snapshotScript, /SHGetKnownFolderPath/);
  assert.match(snapshotScript, /CreateShortcut\(\$shortcut\)\.TargetPath/);
});

test("profile manifest proves uninstall leaves exact throwaway data bytes", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "installed-smoke-test-"));
  try {
    await mkdir(path.join(fixture, "images"));
    await writeFile(path.join(fixture, "paintwarden.sqlite"), "database fixture");
    await writeFile(path.join(fixture, "images", "miniature.png"), "image fixture");
    const before = await profileManifest(fixture);
    assert.equal(Object.keys(before).length, 2);
    assert.equal(before["paintwarden.sqlite"], await sha256(path.join(fixture, "paintwarden.sqlite")));
    assert.deepEqual(await profileManifest(fixture), before);
    await writeFile(path.join(fixture, "images", "miniature.png"), "changed image fixture");
    assert.notDeepEqual(await profileManifest(fixture), before);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test(
  "profile fixture hashing does not follow symlinks outside the profile",
  { skip: process.platform === "win32" },
  async () => {
    const fixture = await mkdtemp(path.join(tmpdir(), "installed-smoke-test-"));
    try {
      await symlink(tmpdir(), path.join(fixture, "outside"));
      await assert.rejects(profileManifest(fixture), /must not contain symlinks/);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  },
);
