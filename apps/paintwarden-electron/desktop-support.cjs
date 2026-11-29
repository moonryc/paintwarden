const { open } = require("node:fs/promises");
const path = require("node:path");
const { zipSync, strToU8 } = require("fflate");
const { phases, redactLog, redactCrashLog } = require("./desktop-log-redaction.cjs");

const bugReportUrl = "https://paintwarden.com/report-a-bug/";
const version = (value) =>
  /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)\.\d{1,4})?$/.test(value) ? value : "unknown";
const language = (value) =>
  ["en", "es", "fr", "de", "it", "pt-BR", "nl", "pl", "ru", "ja", "ko", "zh-Hans", "zh-Hant"].includes(value)
    ? value
    : "en";
function supportSummary(input) {
  return {
    version: version(input.version),
    os: ["macOS", "Windows", "Linux"].includes(input.os) ? input.os : "Other",
    mode: input.mode === "remote" ? "remote" : "local",
    language: language(input.language),
    ...(input.mode === "remote" ? { serverVersion: version(input.serverVersion) } : {}),
    migrationState: phases.has(input.migrationState) ? input.migrationState : "idle",
    recentErrors: [],
  };
}

async function readLog(file, redact = redactLog) {
  let handle;
  try {
    // O_NOFOLLOW prevents exporting unrelated files through a substituted log symlink.
    handle = await open(
      file,
      require("node:fs").constants.O_RDONLY | (require("node:fs").constants.O_NOFOLLOW || 0),
    );
    const stats = await handle.stat();
    if (!stats.isFile()) return null;
    const size = Math.min(stats.size, 2 * 1024 * 1024);
    const bytes = Buffer.alloc(size);
    await handle.read(bytes, 0, size, stats.size - size);
    return redact(bytes.toString("utf8"));
  } catch (error) {
    if (["ENOENT", "ELOOP"].includes(error.code)) return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

async function createSupportBundle(directory, input, { crashDirectory } = {}) {
  const summary = supportSummary(input);
  const files = {};
  for (const name of ["vault-server.log", "vault-desktop.log"]) {
    for (const suffix of ["", ".1", ".2", ".3"]) {
      const text = await readLog(path.join(directory, name + suffix));
      if (text === null) continue;
      files[`logs/${name}${suffix}`] = strToU8(text);
      summary.recentErrors.push(
        ...text
          .split("\n")
          .filter((line) => line.startsWith("error:"))
          .map((line) => line.split(" ")[0]),
      );
    }
  }
  if (input.mode === "local" && crashDirectory) {
    for (const suffix of ["", ".1", ".2", ".3"]) {
      const text = await readLog(path.join(crashDirectory, "crash.log" + suffix), redactCrashLog);
      if (text !== null) files[`logs/crash.log${suffix}`] = strToU8(text);
    }
  }
  summary.recentErrors = [...new Set(summary.recentErrors)].slice(-20);
  files["summary.json"] = strToU8(JSON.stringify(summary, null, 2));
  return zipSync(files, { level: 6 });
}
function buildBugReportUrl(input) {
  // Do not build/read diagnostics for a browser navigation.
  const url = new URL(bugReportUrl);
  url.searchParams.set("lang", language(input.language));
  return url.href;
}
function allowedBugReportUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (url.origin + url.pathname !== bugReportUrl || url.username || url.password || url.hash) return false;
    const keys = [...url.searchParams.keys()];
    if (keys.length !== 1 || keys[0] !== "lang") return false;
    // Exact canonical match rejects unknown languages, extra/duplicate fields,
    // encoded aliases, fragments, credentials and normalized lookalike URLs.
    return buildBugReportUrl({ language: url.searchParams.get("lang") }) === value;
  } catch {
    return false;
  }
}
async function openBugReport(input, openExternal) {
  const url = buildBugReportUrl(input);
  if (!allowedBugReportUrl(url)) throw new Error("Invalid bug report URL");
  await openExternal(url);
  return true;
}
module.exports = {
  supportSummary,
  redactLog,
  createSupportBundle,
  buildBugReportUrl,
  allowedBugReportUrl,
  openBugReport,
};
