const { PREFIX: crashPrefix, projectDesktopCrash } = require("./desktop-crash.cjs");
const phases = new Set(["idle", "starting", "backing-up", "migrating", "ready", "failed"]);

// Fail-closed redaction: do not try to guess arbitrary vault content or future secret
// formats. Export only constant event labels, never free text, stack traces, SQL,
// identifiers, paths, messages, URLs, or values parsed from ordinary log lines.
// Structured crash markers use an explicit safe-field projection instead of free text.
// Even recognized ordinary lines cannot carry trailing text into the support bundle.
function redactLog(text) {
  return (
    text
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-2000)
      .map((line) => {
        if (line.startsWith(crashPrefix)) {
          try {
            const entry = projectDesktopCrash(JSON.parse(line.slice(crashPrefix.length)));
            if (entry) return `error:${entry.event} ${JSON.stringify(entry)}`;
          } catch {
            /* Fail closed for malformed structured events. */
          }
          return "[omitted]";
        }
        if (line.startsWith("PAINTWARDEN_STARTUP ")) {
          try {
            const event = JSON.parse(line.slice(20));
            if (phases.has(event.phase)) return `startup:${event.phase}`;
          } catch {
            /* Omit malformed protocol and all its values. */
          }
        }
        if (/Starting bundled server/.test(line)) return "server:starting";
        if (/Server exited:/.test(line)) return "server:exited";
        if (/SQLITE_CONSTRAINT_FOREIGNKEY/.test(line)) return "error:foreign-key";
        if (/SQLITE_BUSY/.test(line)) return "error:database-busy";
        if (/SQLITE_CORRUPT/.test(line)) return "error:database-corrupt";
        if (/error|failed|exception/i.test(line)) return "error:details-omitted";
        return "[omitted]";
      })
      .join("\n") + "\n"
  );
}

// Server crash.log is JSONL. Reproject even already-redacted records: old/future
// versions, manually edited logs and malformed lines must never bypass privacy.
const crashKinds = {
  server: new Set(["uncaughtException", "unhandledRejection", "startup"]),
  client: new Set(["error", "unhandledrejection", "react"]),
};
const crashMessages = new Set([
  "error:foreign-key",
  "error:database-busy",
  "error:database-corrupt",
  "error:details-omitted",
]);
function redactCrashLog(text) {
  return (
    text
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-2000)
      .map((line) => {
        try {
          const value = JSON.parse(line);
          if (
            !value ||
            typeof value.source !== "string" ||
            !Object.hasOwn(crashKinds, value.source) ||
            !crashKinds[value.source].has(value.kind) ||
            typeof value.time !== "string" ||
            !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.time) ||
            !Number.isFinite(Date.parse(value.time))
          )
            return "[omitted]";
          const message = crashMessages.has(value.message)
            ? value.message
            : typeof value.message === "string"
              ? redactLog(value.message)
                  .split("\n")
                  .find((label) => crashMessages.has(label))
              : undefined;
          return JSON.stringify({
            time: value.time,
            source: value.source,
            appVersion:
              typeof value.appVersion === "string" &&
              /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)\.\d{1,4})?$/.test(value.appVersion)
                ? value.appVersion
                : "unknown",
            kind: value.kind,
            message: message || "error:details-omitted",
            stack: "[omitted]",
            url: "[omitted]",
            userAgent: "[omitted]",
          });
        } catch {
          return "[omitted]";
        }
      })
      .join("\n") + "\n"
  );
}

module.exports = { phases, redactLog, redactCrashLog };
