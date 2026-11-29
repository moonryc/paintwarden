import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { _electron as electron } from "playwright";
import { expect as playwrightExpect } from "playwright/test";

const expect = playwrightExpect.configure({ timeout: 20000 });
const sourceName = "Native lifecycle backup miniature";
const replacedName = "Native lifecycle replace removes this miniature";
const restoredOwner = "native-lifecycle-restored-owner";
const restoredPassword = "Synthetic-native-lifecycle-2026!";

async function navigate(page, name) {
  const menu = page.getByRole("button", { name: "Open navigation", exact: true });
  if (await menu.isVisible()) await menu.click();
  if (name === "Settings") {
    await page.getByRole("button", { name: /Data & settings/ }).click();
    await page.getByRole("heading", { name: "Data & settings", exact: true, level: 1 }).waitFor();
  } else {
    await page
      .getByRole("navigation", { name: "Primary", exact: true })
      .getByRole("button", { name, exact: true })
      .click();
    await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor();
  }
}

async function addMiniature(page, name) {
  await navigate(page, "Workbench");
  await page.getByRole("button", { name: "Add miniature", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add a miniature", exact: true });
  await dialog.getByRole("textbox", { name: /^Name/ }).fill(name);
  await dialog.locator("button[type=submit]").click();
  await page.getByRole("button", { name: "Close project", exact: true }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
}

async function authStatus(page) {
  return page.evaluate(async () => {
    const response = await fetch("/api/auth/status", { cache: "no-store" });
    if (!response.ok) throw new Error(`Auth status HTTP ${response.status}`);
    return response.json();
  });
}

async function quitCleanly(application) {
  const child = application.process();
  assert.equal(child.exitCode, null, "Restore fixture must be alive before intentional quit");
  assert.equal(child.signalCode, null);
  let timer;
  try {
    await Promise.race([
      Promise.all([
        new Promise((resolve, reject) =>
          child.once("exit", (code, signal) => {
            try {
              assert.equal(code, 0, "Restore fixture production quit exits successfully");
              assert.equal(signal, null, "Restore fixture quit requires no signal");
              resolve();
            } catch (error) {
              reject(error);
            }
          }),
        ),
        application
          .evaluate(({ app }) => {
            setImmediate(() => app.quit());
          })
          .catch((error) => {
            if (!/closed|disconnect/i.test(String(error))) throw error;
          }),
      ]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Restore fixture app.quit timed out")), 20000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function assertHidden(application) {
  assert.equal(
    await application.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().length > 0 &&
        BrowserWindow.getAllWindows().every(
          (window) => !window.isVisible() && !window.webContents.getBackgroundThrottling(),
        ),
    ),
    true,
    "All lifecycle windows must stay hidden and unthrottled",
  );
}

// Hidden Windows windows can stall CDP's Page.captureScreenshot after an
// inspector reconnect, even with a fully rendered, unthrottled page. Use the
// native webContents capture path (also used by the exact titlebar pixel test)
// for evidence on both platforms; never reveal the window to force a frame.
async function screenshot(application, filename) {
  const png = await application.evaluate(async ({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows();
    if (windows.length !== 1 || windows[0].isVisible()) throw new Error("Expected one hidden fixture window");
    const image = await windows[0].webContents.capturePage();
    if (image.isEmpty()) throw new Error("Native evidence capture is empty");
    return image.toPNG().toString("base64");
  });
  await writeFile(filename, Buffer.from(png, "base64"));
}

// Stub only the native destination picker, never the production export/IPC path.
async function withSaveDestination(application, filename, action) {
  await application.evaluate(({ dialog }, filename) => {
    if (globalThis.__lifecycleSaveDialog) throw new Error("Lifecycle dialog stub already installed");
    globalThis.__lifecycleSaveDialog = dialog.showSaveDialog;
    globalThis.__lifecycleSaveCalls = 0;
    dialog.showSaveDialog = async () => {
      globalThis.__lifecycleSaveCalls++;
      return { canceled: false, filePath: filename };
    };
  }, filename);
  try {
    await action();
    assert.equal(
      await application.evaluate(() => globalThis.__lifecycleSaveCalls),
      1,
      "Real renderer action invoked exactly one native save dialog",
    );
    const bytes = await readFile(filename);
    assert.equal(bytes.readUInt32LE(0), 0x04034b50, "Native export wrote a ZIP");
    return bytes;
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showSaveDialog = globalThis.__lifecycleSaveDialog;
      delete globalThis.__lifecycleSaveDialog;
      delete globalThis.__lifecycleSaveCalls;
    });
  }
}

async function exportBackup(application, page, filename) {
  await navigate(page, "Settings");
  // Observe the completed UI operation rather than a stale toast from a prior export.
  return withSaveDestination(application, filename, async () => {
    const button = page
      .getByRole("region", { name: "Data", exact: true })
      .getByRole("button", { name: "Export", exact: true });
    await button.click();
    await expect(page.getByText("Backup exported", { exact: true })).toBeVisible();
    await expect(button).toBeEnabled();
  });
}

function backupContents(bytes) {
  const entries = unzipSync(bytes);
  assert.ok(entries["backup.json"], "Backup contains its manifest");
  const manifest = JSON.parse(strFromU8(entries["backup.json"]));
  assert.equal(manifest.format, "paintwarden-backup");
  assert.ok([1, 2].includes(manifest.version));
  assert.ok(Object.keys(manifest.tables).length > 0);
  // Export timestamp and row order are not vault data. All table fields and every
  // image byte are: compare those exactly, not just counts or one UI title.
  const tables = Object.fromEntries(
    Object.entries(manifest.tables)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, rows]) => [
        key,
        [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      ]),
  );
  const files = Object.fromEntries(
    Object.entries(entries)
      .filter(([name]) => name !== "backup.json")
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, bytes]) => [name, createHash("sha256").update(bytes).digest("hex")]),
  );
  return { tables, files, images: [...(manifest.images ?? [])].sort() };
}

/** Installed/packaged native lifecycle acceptance. Never reads a personal profile.
 * The caller retains ownership of application/page; only the second fixture is
 * closed/relaunched here. Returns artifact paths plus explicit test limitations.
 */
export async function runNativeLifecycleFlow({
  application,
  page,
  profile,
  evidence,
  record,
  executable,
  env,
}) {
  assert.ok(path.isAbsolute(profile) && path.isAbsolute(evidence) && path.isAbsolute(executable));
  await mkdir(evidence, { recursive: true });
  const result = {
    sourceProfile: profile,
    supportZip: path.join(evidence, "lifecycle-support.zip"),
    backupZip: path.join(evidence, "lifecycle-backup.zip"),
    limitations: [
      "Native file-save destination pickers are stubbed; renderer, preload, IPC, server and ZIP writers are real.",
      "Desktop crash recorder is exercised with a synthetic Electron crash event, not a destructive OS crash; server crash.log uses the real diagnostics HTTP route.",
      "TODO(desktop-session-persistence): current desktop relaunch loses pv_session; if login is needed, the test signs in again before asserting restored data.",
    ],
  };
  await assertHidden(application);
  await page.setViewportSize({ width: 1440, height: 1050 });
  await navigate(page, "Settings");
  const beta = page.getByRole("switch", { name: "Beta features", exact: true });
  await expect(beta).not.toBeChecked();
  assert.equal((await authStatus(page)).betaFeatures, false, "Fresh owner beta preference defaults OFF");
  await expect(page.getByRole("button", { name: /Paint Tools/ })).toHaveCount(0);
  await screenshot(application, path.join(evidence, "lifecycle-beta-default-off.png"));
  await beta.click();
  await expect(beta).toBeChecked();
  await expect.poll(async () => (await authStatus(page)).betaFeatures).toBe(true);
  await expect(page.getByRole("button", { name: /Paint Tools/ })).toBeVisible();
  await page.reload();
  await navigate(page, "Settings");
  await expect(beta).toBeChecked();
  assert.equal((await authStatus(page)).betaFeatures, true, "Beta ON survives renderer reload");
  await screenshot(application, path.join(evidence, "lifecycle-beta-on.png"));
  record("Beta features defaults OFF, hides Paint Tools, toggles ON through UI and persists across reload");

  const help = page.getByRole("region", { name: "Help & About", exact: true });
  await expect(help.getByRole("heading", { name: "Help & About", exact: true })).toBeVisible();
  await help.getByRole("button", { name: /^About Paintwarden/ }).click();
  const about = page.getByRole("dialog", { name: "About Paintwarden", exact: true });
  const version = await application.evaluate(({ app }) => app.getVersion());
  await expect(about.getByText(version, { exact: true })).toBeVisible();
  await expect(about.locator("dl")).toContainText(process.platform === "darwin" ? "macOS" : "Windows");
  await expect(about.locator("dl")).toContainText("Local");
  await screenshot(application, path.join(evidence, "lifecycle-about.png"));
  await page.keyboard.press("Escape");
  await expect(about).toHaveCount(0);

  // A real server crash report exercises validation, persistence and the redactor
  // without deliberately crashing the renderer (which would kill unrelated flows).
  const secret = "LIFECYCLE_PRIVATE_CANARY_8c5e43";
  const diagnostics = await page.evaluate(async (secret) => {
    const response = await fetch("/api/diagnostics/crash", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "error",
        message: `SQLITE_BUSY token=${secret}`,
        stack: `Error ${secret}\n at privateFixture (/private/${secret}/vault.js:1:2)`,
        url: `https://private.invalid/${secret}?token=${secret}`,
        userAgent: secret,
      }),
    });
    return { status: response.status, body: await response.json() };
  }, secret);
  assert.equal(diagnostics.status, 200);
  assert.equal(diagnostics.body.ok, true);
  const crashes = (await readFile(path.join(profile, "crash.log"), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.ok(
    crashes.some(
      (entry) =>
        entry.source === "client" &&
        entry.kind === "error" &&
        /^SQLITE_BUSY token: \[redacted\]$/.test(entry.message),
    ),
    "Real server crash.log retains the crash and scrubs its credential value",
  );
  const logs = await application.evaluate(({ app, BrowserWindow }, secret) => {
    app.emit("render-process-gone", {}, BrowserWindow.getAllWindows()[0].webContents, {
      reason: "crashed",
      exitCode: 139,
      name: secret,
      url: `https://${secret}.invalid/`,
    });
    return app.getPath("logs");
  }, secret);
  await expect
    .poll(async () => readFile(path.join(logs, "vault-desktop.log"), "utf8"))
    .toContain('"event":"render-process-gone"');
  // Put hostile legacy/free-text content in a rotated log too: the support ZIP
  // must reproject files, not assume they were previously sanitized.
  await appendFile(
    path.join(logs, "vault-server.log.3"),
    `\nSQLITE_BUSY token=${secret} /private/${secret}/paintwarden.sqlite\n`,
  );
  await help.getByRole("button", { name: /^Save support bundle/ }).click();
  const preview = page.getByRole("dialog", { name: "Review support bundle", exact: true });
  await expect(preview.locator("pre")).toContainText(version);
  const supportBytes = await withSaveDestination(application, result.supportZip, async () => {
    await preview.getByRole("button", { name: "Save file", exact: true }).click();
    await expect(preview.getByText("Support bundle saved.", { exact: true })).toBeVisible();
  });
  const support = unzipSync(supportBytes);
  assert.ok(support["summary.json"] && support["logs/crash.log"] && support["logs/vault-desktop.log"]);
  const summary = JSON.parse(strFromU8(support["summary.json"]));
  assert.equal(summary.version, version);
  assert.equal(summary.mode, "local");
  assert.equal(summary.language, "en");
  assert.ok(summary.recentErrors.includes("error:render-process-gone"));
  const supportText = Object.values(support)
    .map((bytes) => strFromU8(bytes))
    .join("\n");
  for (const privateValue of [secret, profile, "paintwarden.sqlite", "private.invalid"]) {
    assert.ok(!supportText.includes(privateValue), `Support ZIP excludes ${privateValue}`);
  }
  assert.match(strFromU8(support["logs/crash.log"]), /error:database-busy/);
  assert.match(strFromU8(support["logs/vault-server.log.3"]), /error:database-busy/);
  const exportedCrash = strFromU8(support["logs/crash.log"])
    .trim()
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map(JSON.parse)
    .find((entry) => entry.source === "client");
  assert.ok(exportedCrash);
  for (const field of ["stack", "url", "userAgent"]) assert.equal(exportedCrash[field], "[omitted]");
  assert.ok(
    Object.keys(support).every(
      (name) =>
        name === "summary.json" ||
        /^logs\/(?:vault-(?:server|desktop)\.log|crash\.log)(?:\.[123])?$/.test(name),
    ),
    "Support ZIP never contains vault files or arbitrary attachments",
  );
  await screenshot(application, path.join(evidence, "lifecycle-support-saved.png"));
  await preview.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(preview).toHaveCount(0);
  record(
    "Help & About version and local mode; real crash.log entry; saved support ZIP redacts secret/path canaries and crash fields",
  );

  await addMiniature(page, sourceName);
  const sourceBackup = backupContents(await exportBackup(application, page, result.backupZip));
  assert.ok(
    sourceBackup.tables.miniatures.some((row) => row.name === sourceName || row.title === sourceName),
  );
  result.restoredProfile = await mkdtemp(path.join(tmpdir(), "paintwarden-lifecycle-restore-"));
  assert.notEqual(result.restoredProfile, profile);
  // Start from caller's sanitized environment, then explicitly strip routing and
  // inspector controls again so this second launch cannot use the first vault.
  const secondEnv = Object.fromEntries(
    Object.entries(env ?? process.env).filter(
      ([key]) =>
        !/^(?:PAINTWARDEN_|DATA_DIR$|DATABASE_PATH$|PORT$|HOST$|NODE_OPTIONS$|ELECTRON_RUN_AS_NODE$|ELECTRON_EXTRA_LAUNCH_ARGS$)/i.test(
          key,
        ),
    ),
  );
  Object.assign(secondEnv, {
    PAINTWARDEN_DESKTOP_DATA_DIR: result.restoredProfile,
    PAINTWARDEN_DISABLE_UPDATES: "1",
    PAINTWARDEN_E2E: "1",
    NODE_ENV: "production",
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
  });
  let second;
  let secondPage;
  const secondErrors = [];
  async function launchSecond() {
    second = await electron.launch({
      executablePath: executable,
      args: ["--lang=en-US", "--hidden"],
      env: secondEnv,
      timeout: 60000,
    });
    secondPage = await second.firstWindow({ timeout: 45000 });
    secondPage.setDefaultTimeout(45000);
    secondPage.on("pageerror", (error) => secondErrors.push(error.message));
    secondPage.on("crash", () => secondErrors.push("Restore fixture renderer crashed"));
    assert.equal(await second.evaluate(({ app }) => app.isPackaged), true);
    assert.equal(
      path.resolve(await second.evaluate(({ app }) => app.getPath("userData"))),
      path.join(result.restoredProfile, "electron"),
    );
    await assertHidden(second);
    await secondPage.setViewportSize({ width: 1440, height: 1050 });
  }
  try {
    await launchSecond();
    await secondPage.getByRole("heading", { name: "Connect to Paintwarden", exact: true }).waitFor();
    await secondPage.getByRole("button", { name: "Use this computer", exact: true }).click();
    await secondPage.getByRole("heading", { name: "Set up Paintwarden", exact: true }).waitFor();
    await secondPage.getByRole("textbox", { name: "Username", exact: true }).fill(restoredOwner);
    await secondPage.locator('input[autocomplete="new-password"]').fill(restoredPassword);
    await secondPage.getByRole("button", { name: "Create account", exact: true }).click();
    await secondPage.getByRole("heading", { name: "Workbench", exact: true, level: 1 }).waitFor();
    await addMiniature(secondPage, replacedName);
    await navigate(secondPage, "Settings");
    await expect(secondPage.getByRole("switch", { name: "Beta features", exact: true })).not.toBeChecked();
    // Playwright's native filechooser supplies the actual exported ZIP to the real
    // input; renderer preview and desktop chunked restore IPC are not bypassed.
    const chooser = secondPage.waitForEvent("filechooser");
    await secondPage.getByRole("button", { name: "Choose file", exact: true }).click();
    await (await chooser).setFiles(result.backupZip);
    const restore = secondPage.getByRole("dialog", { name: "Restore backup", exact: true });
    await expect(restore).toBeVisible();
    await restore.getByRole("radio", { name: /^Replace this vault/ }).check();
    await expect(restore.getByRole("radio", { name: /^Replace this vault/ })).toBeChecked();
    await screenshot(second, path.join(evidence, "lifecycle-replace-preview.png"));
    await restore.getByRole("button", { name: "Replace vault", exact: true }).click();
    await expect(restore).toHaveCount(0);
    await expect(secondPage.getByText("Vault replaced from backup", { exact: true })).toBeVisible();
    assert.equal((await authStatus(secondPage)).username, restoredOwner, "Replace keeps destination owner");
    assert.equal(
      (await authStatus(secondPage)).betaFeatures,
      false,
      "Backup does not replace account beta preference",
    );
    const restoredZip = path.join(evidence, "lifecycle-restored-backup.zip");
    assert.deepEqual(
      backupContents(await exportBackup(second, secondPage, restoredZip)),
      sourceBackup,
      "Replace exactly restores every exported table field and image byte, deleting destination-only data",
    );
    await navigate(secondPage, "Workbench");
    await expect(secondPage.getByText(sourceName, { exact: true })).toBeVisible();
    await expect(secondPage.getByText(replacedName, { exact: true })).toHaveCount(0);
    await screenshot(second, path.join(evidence, "lifecycle-restored-workbench.png"));
    record(
      "Native backup exported; second isolated owner previews and Replace-restores ZIP, removes destination-only miniature and matches every table/image",
    );
    await assertHidden(second);
    await quitCleanly(second);
    second = undefined;
    await launchSecond();
    // TODO(desktop-session-persistence): main-process pv_session currently does
    // not survive relaunch. Accept the future fixed path too, but never skip data
    // assertions when the current app requires reauthentication.
    const login = secondPage.getByRole("heading", { name: "Sign in to Paintwarden", exact: true });
    const workbench = secondPage.getByRole("heading", { name: "Workbench", exact: true, level: 1 });
    await expect(login.or(workbench)).toBeVisible();
    assert.equal((await authStatus(secondPage)).setupRequired, false);
    result.relaunchRequiredLogin = await login.isVisible();
    if (result.relaunchRequiredLogin) {
      await screenshot(second, path.join(evidence, "lifecycle-relaunch-login.png"));
      await secondPage.getByRole("textbox", { name: "Username", exact: true }).fill(restoredOwner);
      await secondPage.locator('input[type="password"]').fill(restoredPassword);
      await secondPage.getByRole("button", { name: "Sign in", exact: true }).click();
    }
    await expect(workbench).toBeVisible();
    assert.equal((await authStatus(secondPage)).username, restoredOwner);
    await expect(secondPage.getByText(sourceName, { exact: true })).toBeVisible();
    await expect(secondPage.getByText(replacedName, { exact: true })).toHaveCount(0);
    const relaunchedZip = path.join(evidence, "lifecycle-relaunched-backup.zip");
    assert.deepEqual(
      backupContents(await exportBackup(second, secondPage, relaunchedZip)),
      sourceBackup,
      "After real process relaunch and UI reauthentication all restored table fields/images persist",
    );
    await screenshot(second, path.join(evidence, "lifecycle-relaunch-verified.png"));
    await assertHidden(second);
    assert.deepEqual(secondErrors, [], "Second-profile renderer has no exceptions or crashes");
    result.tableCounts = Object.fromEntries(
      Object.entries(sourceBackup.tables).map(([name, rows]) => [name, rows.length]),
    );
    result.imageFiles = Object.keys(sourceBackup.files).length;
    result.version = version;
    await quitCleanly(second);
    second = undefined;
    record(
      "Second profile relaunch reauthenticates when needed and preserves exact data; hidden fixture app.quit exits 0 without signals twice",
    );
  } catch (error) {
    if (secondPage && !secondPage.isClosed()) {
      await secondPage
        .screenshot({ path: path.join(evidence, "lifecycle-restore-failure.png"), timeout: 5000 })
        .catch(() => {});
      await writeFile(
        path.join(evidence, "lifecycle-restore-failure.html"),
        await secondPage.content(),
      ).catch(() => {});
    }
    throw error;
  } finally {
    await second?.close();
  }
  await assertHidden(application);
  await writeFile(path.join(evidence, "lifecycle-results.json"), JSON.stringify(result, null, 2) + "\n");
  return result;
}
