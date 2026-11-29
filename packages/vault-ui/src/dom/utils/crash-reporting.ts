export type CrashKind = "react" | "error" | "unhandledrejection";
export type CrashReport = {
  kind: CrashKind;
  message: string;
  stack: string;
  componentStack?: string;
  url: string;
  userAgent: string;
};
export type CrashReporter = (kind: CrashKind, error: unknown, componentStack?: string | null) => void;

type ReporterEnvironment = {
  send: (report: CrashReport) => Promise<unknown>;
  now: () => number;
  userAgent: () => string;
  pathname: () => string;
};

const maxRecentReports = 64;
const dedupeMilliseconds = 60_000;

// Keep diagnostics bounded. The server applies the canonical secret scrubber
// before local persistence; support exports separately use fail-closed labels.
function boundedText(value: string, budget: number): string {
  let text = value.slice(0, budget);
  // Budgets include UTF-8 and JSON escaping, not just JavaScript code units.
  // All fields together stay below the endpoint's 16 KiB body limit.
  const encoder = new TextEncoder();
  while (encoder.encode(JSON.stringify(text)).length > budget + 2) {
    text = text.slice(0, Math.floor(text.length * 0.75));
  }
  return text;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return boundedText(error.message, 2048);
  if (["string", "number", "boolean", "bigint"].includes(typeof error))
    return boundedText(String(error), 2048);
  // Never serialize arbitrary rejection objects: these can contain whole vaults.
  return "Non-Error rejection";
}

/** Best effort only: reporting must never cause an error or an unhandled rejection. */
export function createCrashReporter(environment: ReporterEnvironment): CrashReporter {
  const recent = new Map<string, number>();
  const seenErrors = new WeakMap<Error, number>();
  return (kind, error, componentStack) => {
    try {
      const nativeError = error instanceof Error;
      const report: CrashReport = {
        kind,
        message: errorMessage(error),
        stack: nativeError && typeof error.stack === "string" ? boundedText(error.stack, 8192) : "",
        ...(typeof componentStack === "string" ? { componentStack: boundedText(componentStack, 2048) } : {}),
        // Never read href, query, fragment, document.cookie or app auth headers.
        url: boundedText(environment.pathname().split(/[?#]/, 1)[0], 2048),
        userAgent: boundedText(environment.userAgent(), 512),
      };
      const key = JSON.stringify(report);
      const now = environment.now();
      if (nativeError) {
        const seenAt = seenErrors.get(error);
        if (seenAt !== undefined && now - seenAt < dedupeMilliseconds) return;
        seenErrors.set(error, now);
      }
      for (const [previous, time] of recent) {
        if (now - time >= dedupeMilliseconds) recent.delete(previous);
      }
      if (recent.has(key)) return;
      if (recent.size >= maxRecentReports) recent.delete(recent.keys().next().value!);
      recent.set(key, now);
      void Promise.resolve(environment.send(report)).catch(() => undefined);
    } catch {
      // Includes hostile Error getters, unavailable browser APIs, and sync fetch failures.
    }
  };
}

export const reportCrash = createCrashReporter({
  send: (report) =>
    fetch("/api/diagnostics/crash", {
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(report),
      keepalive: true,
    }),
  now: () => Date.now(),
  userAgent: () => (typeof navigator === "undefined" ? "" : navigator.userAgent),
  pathname: () => (typeof location === "undefined" ? "/" : location.pathname),
});

const installed = new WeakMap<Window, () => void>();

/** Install once at app initialization, before rendering (also covers event handlers). */
export function installGlobalCrashHandlers(
  target: Window | undefined = typeof window === "undefined" ? undefined : window,
  report: CrashReporter = reportCrash,
): () => void {
  if (!target) return () => undefined;
  const existing = installed.get(target);
  if (existing) return existing;
  const onError = (event: ErrorEvent) => {
    try {
      report("error", event.error ?? (event.message || "Resource error"));
    } catch {
      // Even an injected reporter must not break the host event handler.
    }
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    try {
      report("unhandledrejection", event.reason);
    } catch {
      // Never log, rethrow or reject from the diagnostic path itself.
    }
  };
  const dispose = () => {
    try {
      target.removeEventListener("error", onError);
      target.removeEventListener("unhandledrejection", onRejection);
    } catch {
      // Cleanup is best effort too (for example during window teardown).
    } finally {
      installed.delete(target);
    }
  };
  try {
    target.addEventListener("error", onError);
    target.addEventListener("unhandledrejection", onRejection);
    installed.set(target, dispose);
  } catch {
    // Do not leave a partial installation if the second listener failed.
    dispose();
  }
  return dispose;
}
