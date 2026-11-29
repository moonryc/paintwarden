// Exercise the real per-user NSIS installer, not the unpacked build. Never touch
// an existing installation; every application profile is an explicit fixture.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const registryNamespace = "50e065bc313411e69bab38c9862bdaf3";

export function installerConfiguration(pkg) {
  const build = pkg.build;
  assert.ok(build?.appId && build.productName && pkg.name, "Expected electron-builder application metadata");
  assert.notEqual(build.nsis?.perMachine, true, "This harness only tests per-user installers");
  // electron-builder's getWindowsInstallationDirName uses sanitizedName for oneClick.
  const directoryName = build.nsis?.oneClick === false ? build.productName : pkg.name;
  for (const name of [directoryName, build.productName, build.nsis?.shortcutName ?? build.productName]) {
    assert.ok(name && !/[<>:"/\\|?*\x00-\x1f]/.test(name), `Unsafe Windows filename: ${name}`);
  }
  const bytes = createHash("sha1")
    .update(Buffer.from(registryNamespace, "hex"))
    .update(build.appId)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString("hex");
  const guid =
    build.nsis?.guid ?? hex.replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5");
  return {
    directoryName,
    executableName: `${build.productName}.exe`,
    uninstallerName: `Uninstall ${build.productName}.exe`,
    shortcutName: `${build.nsis?.shortcutName ?? build.productName}.lnk`,
    displayName: build.nsis?.uninstallDisplayName ?? build.productName,
    guid,
  };
}

export function sameWindowsPath(actual, expected) {
  return (
    typeof actual === "string" &&
    path.win32.resolve(actual).toLowerCase() === path.win32.resolve(expected).toLowerCase()
  );
}

export function uninstallExecutable(command) {
  // Never execute registry command strings. Only accept builder's known command
  // format and compare its executable to the exact path owned by this test.
  const match = /^"([^"\r\n]+)"[ \t]+\/currentuser(?:[ \t]+\/S)?$/i.exec(command ?? "");
  assert.ok(match && !/[\r\n]/.test(command), `Unexpected per-user uninstall command: ${command}`);
  return match[1];
}

export function assertCleanSnapshot(snapshot) {
  assert.equal(snapshot.directoryExists, false, "Refusing to overwrite an existing install directory");
  assert.equal(snapshot.shortcutExists, false, "Refusing to overwrite an existing Start menu shortcut");
  assert.equal(snapshot.desktopShortcutExists, false, "Refusing to overwrite an existing desktop shortcut");
  assert.equal(snapshot.entries.length, 0, "Refusing to modify an existing HKCU/HKLM uninstall registration");
  assert.equal(snapshot.registrations.length, 0, "Refusing to modify an existing application registration");
}

export function assertOwnedInstallation(snapshot) {
  assert.equal(snapshot.uninstallerExists, true, "Test installation has no uninstaller");
  assert.ok(snapshot.entries.length > 0, "Missing HKCU uninstall entry");
  for (const entry of snapshot.entries) {
    assert.equal(entry.hive, "CurrentUser", "Refusing to uninstall a machine-wide installation");
    assert.ok(sameWindowsPath(uninstallExecutable(entry.uninstallString), snapshot.uninstaller));
    assert.ok(sameWindowsPath(uninstallExecutable(entry.quietUninstallString), snapshot.uninstaller));
    assert.match(entry.quietUninstallString, /\s\/S$/i);
  }
  assert.ok(snapshot.registrations.length > 0, "Missing application InstallLocation");
  for (const entry of snapshot.registrations) {
    assert.equal(entry.hive, "CurrentUser");
    assert.ok(
      sameWindowsPath(entry.installLocation, snapshot.installDirectory),
      "Unexpected InstallLocation",
    );
  }
}

export function assertInstalledSnapshot(snapshot, config) {
  assertOwnedInstallation(snapshot);
  assert.equal(snapshot.executableExists, true, "Missing installed executable");
  assert.equal(snapshot.directoryExists, true);
  assert.equal(snapshot.shortcutExists, true, "Missing per-user Start menu shortcut");
  assert.ok(
    sameWindowsPath(snapshot.shortcutTarget, snapshot.executable),
    "Shortcut targets the wrong executable",
  );
  for (const entry of snapshot.entries) assert.equal(entry.displayName, config.displayName);
}

export function assertRemovedSnapshot(snapshot) {
  assert.equal(snapshot.executableExists, false, "Executable remains after uninstall");
  assert.equal(snapshot.uninstallerExists, false, "Uninstaller remains after uninstall");
  assert.equal(snapshot.directoryExists, false, "Install directory remains after uninstall");
  assert.equal(snapshot.shortcutExists, false, "Start menu shortcut remains after uninstall");
  assert.equal(snapshot.desktopShortcutExists, false, "Desktop shortcut remains after uninstall");
  assert.equal(snapshot.entries.length, 0, "Uninstall registry entry remains");
  assert.equal(snapshot.registrations.length, 0, "Application registry entry remains");
}

export async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function profileManifest(directory) {
  const result = {};
  async function visit(relative) {
    for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      assert.equal(entry.isSymbolicLink(), false, "Fixture profile must not contain symlinks");
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile())
        result[child.split(path.sep).join("/")] = await sha256(path.join(directory, child));
    }
  }
  await visit("");
  return result;
}

// UTF-8 JSON in an environment variable avoids PowerShell/Windows command-line
// interpolation of installer, artifact and profile paths (spaces included).
export const snapshotScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:PAINTWARDEN_INSTALLER_PAYLOAD)) | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UserProgramsFolder {
  [DllImport("shell32.dll")] public static extern int SHGetKnownFolderPath(ref Guid id, uint flags, IntPtr token, out IntPtr path);
}
'@
$id = [Guid]'5CD7AEE2-2219-4A67-B85D-6C9CE15660CB'
$pointer = [IntPtr]::Zero
try {
  $hr = [UserProgramsFolder]::SHGetKnownFolderPath([ref]$id, 0x8000, [IntPtr]::Zero, [ref]$pointer)
  if ($hr -ne 0) { throw "SHGetKnownFolderPath failed: $hr" }
  $programs = [Runtime.InteropServices.Marshal]::PtrToStringUni($pointer)
} finally { if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::FreeCoTaskMem($pointer) } }
$install = Join-Path $programs $p.directoryName
$exe = Join-Path $install $p.executableName
$uninstaller = Join-Path $install $p.uninstallerName
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) $p.shortcutName
$desktopShortcut = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) $p.shortcutName
$shortcutTarget = $null
if (Test-Path -LiteralPath $shortcut) {
  $shell = New-Object -ComObject WScript.Shell
  $shortcutTarget = $shell.CreateShortcut($shortcut).TargetPath
}
$entries = @()
$registrations = @()
foreach ($hive in @('CurrentUser', 'LocalMachine')) {
  foreach ($view in @('Registry64', 'Registry32')) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::$hive, [Microsoft.Win32.RegistryView]::$view)
    try {
      $key = $base.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall')
      if ($null -ne $key) {
        try {
          foreach ($name in $key.GetSubKeyNames()) {
            $item = $key.OpenSubKey($name)
            try {
              if (($item.GetValue('DisplayName') -eq $p.displayName) -or ($name -eq $p.guid)) {
                $entries += [ordered]@{ hive=$hive; view=$view; key=$name; displayName=$item.GetValue('DisplayName'); displayVersion=$item.GetValue('DisplayVersion'); uninstallString=$item.GetValue('UninstallString'); quietUninstallString=$item.GetValue('QuietUninstallString') }
              }
            } finally { if ($null -ne $item) { $item.Dispose() } }
          }
        } finally { $key.Dispose() }
      }
      $registration = $base.OpenSubKey(('Software\' + $p.guid))
      if ($null -ne $registration) {
        try { $registrations += [ordered]@{ hive=$hive; view=$view; installLocation=$registration.GetValue('InstallLocation') } }
        finally { $registration.Dispose() }
      }
    } finally { $base.Dispose() }
  }
}
[ordered]@{ installDirectory=$install; executable=$exe; uninstaller=$uninstaller; shortcut=$shortcut; directoryExists=(Test-Path -LiteralPath $install); executableExists=(Test-Path -LiteralPath $exe -PathType Leaf); uninstallerExists=(Test-Path -LiteralPath $uninstaller -PathType Leaf); shortcutExists=(Test-Path -LiteralPath $shortcut -PathType Leaf); desktopShortcut=$desktopShortcut; desktopShortcutExists=(Test-Path -LiteralPath $desktopShortcut); shortcutTarget=$shortcutTarget; entries=@($entries); registrations=@($registrations) } | ConvertTo-Json -Depth 8 -Compress
`;

export const startProcessScript = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:PAINTWARDEN_INSTALLER_PAYLOAD)) | ConvertFrom-Json
$child = Start-Process -FilePath $p.executable -ArgumentList $p.arguments -WorkingDirectory $env:TEMP -Wait -PassThru -RedirectStandardOutput $p.stdout -RedirectStandardError $p.stderr
[ordered]@{ exitCode=$child.ExitCode; processId=$child.Id } | ConvertTo-Json -Compress
if ($child.ExitCode -ne 0) { exit $child.ExitCode }
`;

async function runProcess(command, args, { evidence, label, payload, timeout = 300_000 }) {
  const logs = { stdout: "", stderr: "" };
  let timeoutError;
  let result;
  try {
    result = await new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        windowsHide: true,
        env: {
          ...process.env,
          ...(payload
            ? { PAINTWARDEN_INSTALLER_PAYLOAD: Buffer.from(JSON.stringify(payload)).toString("base64") }
            : {}),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      for (const stream of ["stdout", "stderr"])
        child[stream].setEncoding("utf8").on("data", (chunk) => {
          // Bound diagnostic memory; full native evidence is written by the child.
          logs[stream] = (logs[stream] + chunk.toString()).slice(-2 * 1024 * 1024);
        });
      const timer = setTimeout(() => {
        timeoutError = new Error(`${label} timed out after ${timeout}ms`);
        // Kill only this invocation's process tree, never by image name.
        if (process.platform === "win32" && child.pid) {
          const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
            timeout: 10_000,
          });
          killer.on("error", () => child.kill());
          killer.on("close", (code) => {
            if (code !== 0) child.kill();
          });
        } else child.kill();
      }, timeout);
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    if (timeoutError) throw timeoutError;
    assert.equal(
      result.code,
      0,
      `${label} failed (${result.code}, ${result.signal}): ${logs.stderr}\n${logs.stdout}`,
    );
    return logs.stdout;
  } finally {
    await Promise.all(
      Object.entries(logs).map(([stream, text]) =>
        writeFile(path.join(evidence, `${label}.${stream}.log`), text),
      ),
    );
  }
}

export async function runInstalledSmoke(options) {
  assert.equal(process.platform, "win32", "Installed NSIS smoke requires Windows");
  const artifacts = path.resolve(
    options.artifacts ?? process.env.E2E_ARTIFACTS_DIR ?? path.join(root, "outputs/windows-installed-smoke"),
  );
  await mkdir(artifacts, { recursive: true });
  const evidence = await mkdtemp(path.join(artifacts, "run-"));
  const fixture = await mkdtemp(path.join(tmpdir(), "paintwarden-installed-smoke-"));
  const profile = path.join(fixture, "upgrade-profile");
  const fullProfile = path.join(fixture, "full-profile");
  const summary = {
    startedAt: new Date().toISOString(),
    evidence,
    fixture,
    profile,
    fullProfile,
    checks: [],
    snapshots: {},
    errors: [],
  };
  const record = (check) => summary.checks.push({ check, status: "PASS", at: new Date().toISOString() });
  let config;
  let installationAttempted = false;
  let snapshot;
  let cleanupAttempted = false;
  const describe = (error) => error?.stack ?? String(error);
  async function powershell(label, script, payload) {
    const scriptPath = path.join(evidence, `${label}.ps1`);
    await writeFile(scriptPath, script);
    const stdout = await runProcess(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { evidence, label, payload },
    );
    return JSON.parse(stdout.replace(/^\uFEFF/, "").trim());
  }
  async function inspect(label) {
    snapshot = await powershell(label, snapshotScript, config);
    summary.snapshots[label] = snapshot;
    await writeFile(path.join(evidence, `${label}.json`), JSON.stringify(snapshot, null, 2));
    return snapshot;
  }
  async function installer(label, executable, argumentsString = "/S /currentuser") {
    const result = await powershell(label, startProcessScript, {
      executable,
      arguments: argumentsString,
      stdout: path.join(evidence, `${label}.installer.stdout.log`),
      stderr: path.join(evidence, `${label}.installer.stderr.log`),
    });
    assert.equal(result.exitCode, 0, `${label} did not exit successfully`);
    record(`${label}: silent per-user process exited 0`);
  }
  async function smoke(lifecycle, selectedProfile) {
    const childArtifacts = path.join(evidence, lifecycle);
    await mkdir(childArtifacts, { recursive: true });
    await runProcess(
      process.execPath,
      [
        path.join(root, "e2e/native-smoke.mjs"),
        "--executable",
        snapshot.executable,
        "--profile",
        selectedProfile,
        "--lifecycle",
        lifecycle,
        "--artifacts",
        childArtifacts,
      ],
      { evidence, label: `native-${lifecycle}`, timeout: 900_000 },
    );
    record(`installed native ${lifecycle} smoke`);
  }
  async function uninstall({ verifyData = false } = {}) {
    cleanupAttempted = true;
    await inspect("before-uninstall");
    assertOwnedInstallation(snapshot);
    const before = await profileManifest(profile);
    const beforeFull = await profileManifest(fullProfile).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    summary.profileManifests = { beforeUpgrade: before, beforeFull };
    if (verifyData)
      assert.ok(
        Object.keys(before).some((name) => name === "paintwarden.sqlite"),
        "Seeded profile database missing",
      );
    // Run a copy outside the install tree with NSIS's final, deliberately
    // unquoted _?= tail. This suppresses the asynchronous self-copy trampoline,
    // makes -Wait authoritative, and lets NSIS remove its original directory.
    const copy = path.join(fixture, "tested-uninstaller.exe");
    await copyFile(snapshot.uninstaller, copy);
    await installer("uninstall", copy, `/S /currentuser _?=${snapshot.installDirectory}`);
    assertRemovedSnapshot(await inspect("after-uninstall"));
    const afterUpgrade = await profileManifest(profile);
    const afterFull = beforeFull ? await profileManifest(fullProfile) : null;
    Object.assign(summary.profileManifests, { afterUpgrade, afterFull });
    assert.deepEqual(afterUpgrade, before, "Uninstall changed the throwaway upgrade profile");
    if (beforeFull) assert.deepEqual(afterFull, beforeFull, "Uninstall changed the throwaway full profile");
    record(
      "uninstall removed installed files/shortcut/registry and preserved explicit fixture profiles byte-for-byte",
    );
  }
  try {
    config = installerConfiguration(
      JSON.parse(await readFile(path.join(root, "apps/paintwarden-electron/package.json"), "utf8")),
    );
    assert.ok(
      options.installer && options["previous-installer"],
      "Provide --installer and --previous-installer",
    );
    const current = path.resolve(options.installer);
    const previous = path.resolve(options["previous-installer"]);
    assert.notEqual(
      current.toLowerCase(),
      previous.toLowerCase(),
      "Previous and current installers must be separate artifacts",
    );
    const currentAsar = path.resolve(
      options["current-app-asar"] ?? path.join(root, "dist/electron/win-unpacked/resources/app.asar"),
    );
    for (const file of [current, previous, currentAsar])
      assert.ok((await stat(file)).isFile(), `Missing input: ${file}`);
    summary.inputs = {
      current,
      previous,
      currentAsar,
      currentInstallerSha256: await sha256(current),
      previousInstallerSha256: await sha256(previous),
      currentAppAsarSha256: await sha256(currentAsar),
    };
    assert.notEqual(
      summary.inputs.currentInstallerSha256,
      summary.inputs.previousInstallerSha256,
      "Upgrade requires distinct previous/current installer payloads",
    );
    assertCleanSnapshot(await inspect("preflight"));
    record("preflight: no pre-existing installation, registry entries or shortcut");
    await mkdir(profile);
    await writeFile(
      path.join(profile, "installed-smoke-fixture.txt"),
      `Disposable profile owned by ${evidence}\n`,
    );
    installationAttempted = true;
    await installer("install-previous", previous);
    assertInstalledSnapshot(await inspect("previous-installed"), config);
    record(
      "previous installer created executable, HKCU uninstall entry, InstallLocation and Start menu link",
    );
    await smoke("seed", profile);
    const previousWeb = await profileManifest(path.join(snapshot.installDirectory, "resources", "web-dist"));
    await installer("install-current", current);
    assertInstalledSnapshot(await inspect("current-installed"), config);
    assert.ok(
      sameWindowsPath(summary.snapshots["previous-installed"].executable, snapshot.executable),
      "Upgrade moved the installation",
    );
    summary.installedAppAsarSha256 = await sha256(
      path.join(snapshot.installDirectory, "resources", "app.asar"),
    );
    assert.equal(
      summary.installedAppAsarSha256,
      summary.inputs.currentAppAsarSha256,
      "Installed app.asar is not the current build",
    );
    const currentWeb = await profileManifest(path.join(path.dirname(currentAsar), "web-dist"));
    const installedWeb = await profileManifest(path.join(snapshot.installDirectory, "resources", "web-dist"));
    assert.deepEqual(installedWeb, currentWeb, "Installed frontend is not the current packaged build");
    summary.frontend = {
      files: Object.keys(currentWeb).length,
      changedFromPrevious: JSON.stringify(previousWeb) !== JSON.stringify(currentWeb),
      matchesCurrent: true,
    };
    record(
      "current installer upgraded in place; installed app.asar and frontend match the current packaged build",
    );
    await smoke("upgrade", profile);
    await smoke("full", fullProfile);
    await uninstall({ verifyData: true });
  } catch (error) {
    summary.errors.push(describe(error));
    console.error(error);
  } finally {
    // Cleanup is allowed only after a clean preflight and this run's install
    // attempt. Independently revalidate registry paths before any uninstall.
    if (installationAttempted && !cleanupAttempted) {
      try {
        await uninstall();
      } catch (error) {
        summary.errors.push(`Failure cleanup: ${describe(error)}`);
      }
    }
    summary.finishedAt = new Date().toISOString();
    summary.status = summary.errors.length ? "FAIL" : "PASS";
    await writeFile(path.join(evidence, "summary.json"), JSON.stringify(summary, null, 2));
    console.log(`Installed Windows smoke ${summary.status}: ${evidence}`);
  }
  assert.equal(
    summary.status,
    "PASS",
    `Installed lifecycle failed; inspect ${path.join(evidence, "summary.json")}`,
  );
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      installer: { type: "string" },
      "previous-installer": { type: "string" },
      artifacts: { type: "string" },
      "current-app-asar": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help)
    console.log(
      "Usage: node scripts/windows-installed-smoke.mjs --previous-installer <previous.exe> --installer <current.exe> [--artifacts <directory>] [--current-app-asar <current packaged app.asar>]",
    );
  else await runInstalledSmoke(values);
}
