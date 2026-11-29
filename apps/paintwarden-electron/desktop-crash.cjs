const PREFIX = "PAINTWARDEN_DESKTOP_CRASH ";
const events = new Set(["render-process-gone", "child-process-gone", "unresponsive"]);
const reasons = new Set([
  "clean-exit",
  "abnormal-exit",
  "killed",
  "crashed",
  "oom",
  "launch-failed",
  "integrity-failure",
  "memory-eviction",
]);
const processTypes = new Set([
  "Utility",
  "Zygote",
  "Sandbox helper",
  "GPU",
  "Pepper Plugin",
  "Pepper Plugin Broker",
  "Unknown",
]);

// Reused at export: never retain names, service names, URLs or arbitrary details.
function projectDesktopCrash(value) {
  if (!value || !events.has(value.event)) return null;
  const result = { event: value.event };
  if (
    typeof value.time === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.time) &&
    Number.isFinite(Date.parse(value.time))
  )
    result.time = value.time;
  if (value.event !== "unresponsive") {
    result.reason = reasons.has(value.reason) ? value.reason : "unknown";
    if (Number.isSafeInteger(value.exitCode) && Math.abs(value.exitCode) <= 0xffffffff)
      result.exitCode = value.exitCode;
  }
  if (value.event === "child-process-gone")
    result.processType = processTypes.has(value.processType) ? value.processType : "Unknown";
  return result;
}

function createCrashRecorder(app, log, now = () => new Date()) {
  function record(event, details = {}) {
    try {
      const entry = projectDesktopCrash({
        event,
        time: now().toISOString(),
        reason: details.reason,
        exitCode: details.exitCode,
        processType: details.type,
      });
      log.write(PREFIX + JSON.stringify(entry) + "\n");
    } catch {
      // A full/unwritable disk must not turn a renderer failure into a main-process crash.
    }
  }
  app.on("render-process-gone", (_event, _contents, details) => record("render-process-gone", details));
  app.on("child-process-gone", (_event, details) => record("child-process-gone", details));
  return {
    trackWindow(window) {
      window.on("unresponsive", () => record("unresponsive"));
    },
  };
}

module.exports = { PREFIX, projectDesktopCrash, createCrashRecorder };
