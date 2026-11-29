import { authenticated, CLIENT_ADDRESS_HEADER, hostAllowed, sameOrigin } from "./auth";
import {
  CRASH_CLIENT_KINDS,
  CRASH_FIELD_LIMITS,
  recentCrashes,
  writeCrash,
  type ClientCrash,
} from "./crash-log";
import { isDesktopNetworkRequest } from "./desktop-network";

const WINDOW_MS = 60_000;
export const CRASH_CLIENT_RATE = 10;
export const CRASH_GLOBAL_RATE = 100;
export const CRASH_TRACKED_CLIENTS = 1024;

export function createCrashRateLimiter(now = Date.now) {
  const clients = new Map<string, { until: number; count: number }>();
  let global = { until: 0, count: 0 };
  return {
    allow(client: string) {
      const time = now();
      if (global.until <= time) global = { until: time + WINDOW_MS, count: 0 };
      if (++global.count > CRASH_GLOBAL_RATE) return false;
      const previous = clients.get(client);
      const entry = previous && previous.until > time ? previous : { until: time + WINDOW_MS, count: 0 };
      // Requests from fresh clients cannot grow memory without bound. A global budget
      // also prevents evicting the map from bypassing the per-client limit.
      clients.delete(client);
      if (clients.size >= CRASH_TRACKED_CLIENTS) clients.delete(clients.keys().next().value!);
      clients.set(client, entry);
      return ++entry.count <= CRASH_CLIENT_RATE;
    },
    trackedClients: () => clients.size,
  };
}

const limiter = createCrashRateLimiter();
const json = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

function validCrash(value: unknown): value is ClientCrash {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.message !== "string" || !(CRASH_CLIENT_KINDS as readonly unknown[]).includes(record.kind))
    return false;
  for (const [field, contents] of Object.entries(record)) {
    if (!Object.hasOwn(CRASH_FIELD_LIMITS, field)) return false;
    if (
      typeof contents !== "string" ||
      contents.length > CRASH_FIELD_LIMITS[field as keyof typeof CRASH_FIELD_LIMITS]
    )
      return false;
  }
  return true;
}

// This is the only anonymous diagnostics capability: append one bounded, redacted
// event. It grants no vault or log reads, even while vault sign-in is disabled.
export async function crashDiagnostics(request: Request): Promise<Response> {
  // hostRefused's normal sign-in exemption cannot apply to an anonymous writer.
  if (!isDesktopNetworkRequest(request) && !hostAllowed(new URL(request.url).hostname))
    return json({ error: "Invalid host" }, 403);
  if (!sameOrigin(request) || request.headers.get("sec-fetch-site") === "cross-site")
    return json({ error: "Invalid origin" }, 403);
  if (request.method === "GET") {
    if (!authenticated(request)) return json({ error: "Owner sign-in required" }, 401);
    return json({ entries: recentCrashes() });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  // Listener overwrites this identity; never consult Forwarded, X-Forwarded-For,
  // userAgent, cookies, or any other client-controlled value for a rate-limit key.
  const client = (request.headers.get(CLIENT_ADDRESS_HEADER) || "unknown").slice(0, 128);
  if (!limiter.allow(client)) {
    const response = json({ error: "Too many crash reports" }, 429);
    response.headers.set("retry-after", "60");
    return response;
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return json({ error: "Expected JSON" }, 415);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid crash report" }, 400);
  }
  if (!validCrash(body)) return json({ error: "Invalid crash report" }, 400);
  if (!writeCrash("client", body.kind, body)) return json({ error: "Crash log unavailable" }, 503);
  return json({ ok: true });
}
