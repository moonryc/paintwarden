import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";

import support from "../../paintwarden-electron/desktop-log-redaction.cjs";

import { APP_VERSION } from "./app-version";
import { scrubCrashPath, scrubCrashText } from "./crash-redaction";

export const CRASH_LOG_BYTES = 256 * 1024;
export const CRASH_LOG_COPIES = 3;
export const CRASH_RECENT_ENTRIES = 200;
export const CRASH_FIELD_LIMITS = {
  kind: 64,
  message: 2048,
  stack: 8192,
  componentStack: 2048,
  url: 2048,
  userAgent: 512,
};
export const CRASH_CLIENT_KINDS = ["error", "unhandledrejection", "react"] as const;
const serverKinds = ["uncaughtException", "unhandledRejection", "startup"] as const;
const messages = new Set([
  "error:foreign-key",
  "error:database-busy",
  "error:database-corrupt",
  "error:details-omitted",
]);
const omitted = "[omitted]";

export type CrashEntry = {
  time: string;
  source: "server" | "client";
  appVersion: string;
  kind: string;
  message: string;
  stack: string;
  url: string;
  userAgent: string;
};
export type ClientCrash = {
  kind: string;
  message: string;
  stack?: string;
  componentStack?: string;
  url?: string;
  userAgent?: string;
};

const filename = () =>
  path.join(process.env.DATA_DIR || path.resolve(process.cwd(), "../../data"), "crash.log");
const safeVersion = (value: unknown) =>
  typeof value === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)\.\d{1,4})?$/.test(value)
    ? value
    : "unknown";

function redactedMessage(message: string) {
  // Reuse the support bundle's fail-closed redactor. Never retain arbitrary exception
  // text, stack frames, route fragments, UA strings, SQL, or values from request headers.
  const label = support.redactLog(`Error: ${message.slice(0, CRASH_FIELD_LIMITS.message)}`).split("\n")[0];
  return messages.has(label) ? label : "error:details-omitted";
}

function project(entry: Partial<CrashEntry>): CrashEntry | null {
  const kinds = entry.source === "server" ? serverKinds : CRASH_CLIENT_KINDS;
  if (
    !["server", "client"].includes(entry.source ?? "") ||
    !(kinds as readonly string[]).includes(entry.kind ?? "") ||
    typeof entry.time !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(entry.time) ||
    !Number.isFinite(Date.parse(entry.time))
  )
    return null;
  return {
    time: entry.time,
    source: entry.source!,
    appVersion: safeVersion(entry.appVersion),
    kind: entry.kind!,
    message: messages.has(entry.message ?? "")
      ? entry.message!
      : redactedMessage(typeof entry.message === "string" ? entry.message : ""),
    stack: omitted,
    url: omitted,
    userAgent: omitted,
  };
}

function remove(file: string) {
  try {
    unlinkSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function rotate(file: string) {
  remove(`${file}.${CRASH_LOG_COPIES}`);
  for (let index = CRASH_LOG_COPIES - 1; index >= 0; index--) {
    try {
      renameSync(index ? `${file}.${index}` : file, `${file}.${index + 1}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

function closeQuietly(descriptor: number | undefined) {
  if (descriptor === undefined) return;
  try {
    closeSync(descriptor);
  } catch {
    // Diagnostics must not replace a fatal exception with a file-close failure.
  }
}

function openLog(file: string) {
  const descriptor = openSync(
    file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    const stats = fstatSync(descriptor);
    if (!stats.isFile() || stats.nlink !== 1) throw new Error("Not a regular crash log");
    return descriptor;
  } catch (error) {
    closeQuietly(descriptor);
    throw error;
  }
}

// Synchronous and best effort: even a fatal exit leaves the entry on disk, but a full
// disk or inaccessible DATA_DIR must never mask the original exception or kill the API.
export function writeCrash(source: CrashEntry["source"], kind: string, error: unknown): boolean {
  let descriptor: number | undefined;
  try {
    const kinds = source === "server" ? serverKinds : CRASH_CLIENT_KINDS;
    if (!(kinds as readonly string[]).includes(kind)) return false;
    const details: Partial<ClientCrash> =
      error instanceof Error
        ? { message: error.message, stack: error.stack }
        : typeof error === "string"
          ? { message: error }
          : source === "client" && error && typeof error === "object"
            ? error
            : { message: "Non-Error thrown value" };
    const entry = {
      time: new Date().toISOString(),
      source,
      appVersion: APP_VERSION,
      kind,
      message: scrubCrashText(details.message, CRASH_FIELD_LIMITS.message),
      stack: scrubCrashText(details.stack, CRASH_FIELD_LIMITS.stack),
      componentStack: scrubCrashText(details.componentStack, CRASH_FIELD_LIMITS.componentStack),
      url: scrubCrashPath(details.url, CRASH_FIELD_LIMITS.url),
      userAgent: scrubCrashText(details.userAgent, CRASH_FIELD_LIMITS.userAgent),
    };
    const bytes = Buffer.from(JSON.stringify(entry) + "\n");
    const file = filename();
    mkdirSync(path.dirname(file), { recursive: true });
    descriptor = openLog(file);
    if (fstatSync(descriptor).size + bytes.length > CRASH_LOG_BYTES) {
      closeSync(descriptor);
      descriptor = undefined;
      rotate(file);
      descriptor = openLog(file);
    }
    let offset = 0;
    while (offset < bytes.length) {
      const length = writeSync(descriptor, bytes, offset);
      if (!length) throw new Error("Incomplete crash log write");
      offset += length;
    }
    fsyncSync(descriptor);
    return true;
  } catch {
    return false;
  } finally {
    closeQuietly(descriptor);
  }
}

export function recentCrashes(): CrashEntry[] {
  const entries: CrashEntry[] = [];
  for (let index = CRASH_LOG_COPIES; index >= 0; index--) {
    let descriptor: number | undefined;
    try {
      descriptor = openSync(
        index ? `${filename()}.${index}` : filename(),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const stats = fstatSync(descriptor);
      if (!stats.isFile() || stats.nlink !== 1) continue;
      const bytes = Buffer.alloc(Math.min(stats.size, CRASH_LOG_BYTES));
      const start = stats.size - bytes.length;
      const length = readSync(descriptor, bytes, 0, bytes.length, start);
      const lines = bytes.subarray(0, length).toString("utf8").split("\n");
      if (start) lines.shift();
      for (const line of lines) {
        if (!line || line.length > 64 * 1024) continue;
        try {
          const value: unknown = JSON.parse(line);
          if (!value || typeof value !== "object" || Array.isArray(value)) continue;
          const entry = project(value);
          if (entry) entries.push(entry);
        } catch {
          // Ignore corrupt/truncated lines, never return their raw contents.
        }
      }
    } catch {
      // Missing/rotated files and unsafe symlinks are not diagnostics failures.
    } finally {
      closeQuietly(descriptor);
    }
  }
  return entries.slice(-CRASH_RECENT_ENTRIES);
}

let installed = false;
export function installFatalCrashLogging() {
  if (installed) return;
  installed = true;
  // Monitor, not an uncaughtException handler: Node retains its normal fatal exit
  // and stderr behavior, including default fatal unhandled promise rejections.
  process.on("uncaughtExceptionMonitor", (error, origin) => writeCrash("server", origin, error));
}
