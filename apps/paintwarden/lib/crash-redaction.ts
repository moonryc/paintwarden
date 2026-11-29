// Local recovery logs retain useful error text and frames, but never knowingly
// persist credentials. Support exports use a separate, stricter fail-closed projection.
// All regex work is bounded by the caller's field cap, including hostile client text.
const REDACTED = "[redacted]";

export function scrubCrashText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  let text = value
    .slice(0, limit)
    .replace(/\p{Cc}/gu, (character) => ("\r\n\t".includes(character) ? character : ""));
  for (const directory of [process.env.DATA_DIR, process.env.DATABASE_PATH]) {
    if (directory && directory.length > 1) text = text.split(directory).join("[data-dir]");
  }
  // Strip credentials, query and fragment from embedded URLs too (e.g. stack frames).
  text = text.replace(/\b(?:https?|file):\/\/[^\s<>"')]+/gi, (match) => {
    try {
      const url = new URL(match);
      return url.protocol === "file:"
        ? decodeURIComponent(url.pathname)
        : `[origin]${decodeURIComponent(url.pathname)}`;
    } catch {
      return "[url]";
    }
  });
  text = text
    .replace(/(?:\/Users\/|\/home\/)[^/\s\\:]+/g, "~")
    .replace(/[A-Za-z]:[\\/]Users[\\/][^\\/\s:]+/gi, "~")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`)
    // Redact the whole remainder of a credential/header line, not just its first
    // whitespace-delimited word. This includes JSON, quoted passwords and cookie lists.
    .replace(
      /\b(authorization|proxy-authorization|cookies?|set-cookie|(?:access|refresh|id)[-_ ]?token|token|(?:client[-_ ]?)?secret|(?:api|private|signing|encryption)[-_ ]?key|session[-_ ]?(?:id|token)|password(?:[-_ ]?hash)?|passwd|setup[-_ ]?code|pv_session)\b["'\s:=]+[^\r\n]*/gi,
      (_match, label: string) => `${label}: ${REDACTED}`,
    )
    .replace(/[A-Za-z0-9.!#$%&'*+?^_`{|}~-]+@[A-Za-z0-9.-]+/g, "[email]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?\b/g, REDACTED)
    .replace(/\b[0-9a-f]{20,}\b/gi, REDACTED)
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, REDACTED)
    .replace(/[A-Za-z0-9_+/-]{32,}={1,2}/g, REDACTED)
    .replace(/[A-Za-z0-9_+=-]{32,}/g, REDACTED)
    // SQL can interpolate vault contents. Retain the error and frames, not SQL lines.
    .replace(
      /\b(?:SELECT\s|INSERT\s+(?:OR\s+(?:REPLACE|IGNORE|ABORT|FAIL|ROLLBACK)\s+)?INTO\s|REPLACE\s+INTO\s|UPDATE\s+[^\r\n]{1,256}?\s+SET\s|DELETE\s+FROM\s)[^\r\n]*/gi,
      "[SQL omitted]",
    );
  return text.slice(0, limit);
}

export function scrubCrashPath(value: unknown, limit: number): string {
  if (typeof value !== "string" || !value) return "";
  try {
    const url = new URL(value.slice(0, limit), "http://diagnostics.invalid");
    return scrubCrashText(decodeURIComponent(url.pathname), limit);
  } catch {
    return "[path omitted]";
  }
}
