// Isolated production browser gate; never connects to an existing/personal server.
// Requires Node >=22.23.5, installed Playwright Chromium, and a CURRENT npm run build.
// node e2e/shared-streams.mjs [--mode=locks|worker|both] (default: both)
// Optional E2E_ARTIFACTS_DIR. Coordinate builds/runs with other workers first.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { expect as playwrightExpect } from "playwright/test";
import { buildSyntheticPlugin } from "../scripts/synthetic-plugin.mjs";

const expect = playwrightExpect.configure({ timeout: 25_000 });
const { values } = parseArgs({ options: { mode: { type: "string", default: "both" } } });
assert.ok(["both", "locks", "worker"].includes(values.mode), "--mode must be locks, worker, or both");
const repo = fileURLToPath(new URL("../", import.meta.url));
const artifacts = process.env.E2E_ARTIFACTS_DIR
  ? path.resolve(process.env.E2E_ARTIFACTS_DIR)
  : await mkdtemp(path.join(os.tmpdir(), "paintwarden-shared-streams-artifacts-"));
const dataDir = await mkdtemp(path.join(os.tmpdir(), "paintwarden-shared-streams-data-"));
await mkdir(artifacts, { recursive: true });
const results = { startedAt: new Date().toISOString(), dataDir, checks: [], modes: [], errors: [] };
let child,
  browser,
  proxy,
  overallTimer,
  interruptedSignal,
  logs = "";
const pages = new Set();
const downstreamSockets = new Set();
const upstreamSockets = new Set();
const activeStreams = new Map();
const history = [];
let nextStream = 0;
function sample(event) {
  const state = {
    at: Date.now(),
    event,
    activeSSE: activeStreams.size,
    browserSockets: downstreamSockets.size,
    upstreamSockets: upstreamSockets.size,
    streams: [...activeStreams.values()],
  };
  history.push(state);
  return state;
}
function checkInterrupted() {
  if (interruptedSignal) throw Error(`Interrupted by ${interruptedSignal}`);
}
function interrupt(signal) {
  interruptedSignal = signal;
  process.exitCode = signal === "SIGINT" ? 130 : 143;
  child?.kill("SIGTERM");
  for (const socket of downstreamSockets) socket.destroy();
  for (const socket of upstreamSockets) socket.destroy();
  void browser?.close().catch(() => {});
}
const onSigint = () => interrupt("SIGINT");
const onSigterm = () => interrupt("SIGTERM");
process.on("SIGINT", onSigint);
process.on("SIGTERM", onSigterm);

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port === 3000 || port === 3175 ? unusedPort() : port;
}
async function startServer(port) {
  await access(path.join(repo, "apps/paintwarden/dist/server.mjs"));
  const env = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_DIR: dataDir,
    PAINTWARDEN_ALLOWED_HOSTS: "paintwarden-streams.test",
  };
  for (const key of ["DATABASE_PATH", "PAINTWARDEN_DESKTOP", "PAINTWARDEN_TRUST_PROXY", "WEB_DIST"])
    delete env[key];
  checkInterrupted();
  let startupLogs = "";
  child = spawn(process.execPath, ["server.mjs"], {
    cwd: path.join(repo, "apps/paintwarden/dist"),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(Error("Production readiness timed out (30s)")), 30_000);
    const exited = (code) => finish(Error(`Production server exited before readiness: ${code}`));
    const failed = (error) => finish(error);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", exited);
      child.off("error", failed);
      error ? reject(error) : resolve();
    }
    child.once("exit", exited);
    child.once("error", failed);
    child.stdout.on("data", (bytes) => {
      logs += bytes;
      startupLogs += bytes;
      if (startupLogs.includes('"phase":"ready"')) finish();
    });
    child.stderr.on("data", (bytes) => {
      logs += bytes;
    });
  });
}
async function stopServer() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  let timer;
  await Promise.race([
    exited,
    new Promise((resolve) => {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 5_000);
    }),
  ]);
  clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) await exited;
  // Only this gate's direct child is signalled; never pkill or port-based cleanup.
}

async function startProxy(port) {
  // Node's HTTP server is HTTP/1.1-only. No routing/mocking/CDP interception, HTTP/2,
  // artificial connection limit, SSE buffering, or synthetic application events.
  proxy = http.createServer((req, res) => {
    assert.equal(req.httpVersion, "1.1");
    const isStream = new URL(req.url, "http://fixture.invalid").pathname === "/api/graphql/stream";
    const id = ++nextStream;
    if (isStream) {
      activeStreams.set(id, {
        id,
        tab: req.headers["x-shared-streams-tab"] ?? "unknown",
        httpVersion: req.httpVersion,
      });
      sample("stream-open");
    }
    const headers = { ...req.headers };
    delete headers["x-shared-streams-tab"];
    // Preserve the browser Host so the app's normal same-origin/CSRF checks remain real.
    const upstream = http.request({
      hostname: "127.0.0.1",
      port,
      method: req.method,
      path: req.url,
      headers,
      agent: false,
    });
    upstream.on("socket", (socket) => {
      upstreamSockets.add(socket);
      socket.once("close", () => {
        upstreamSockets.delete(socket);
      });
    });
    upstream.on("response", (response) => {
      res.writeHead(response.statusCode, response.headers);
      res.flushHeaders();
      response.on("error", () => res.destroy());
      response.pipe(res);
    });
    upstream.on("error", () => {
      if (res.headersSent) res.destroy();
      else {
        res.writeHead(502);
        res.end("Owned fixture server unavailable");
      }
    });
    res.once("close", () => {
      upstream.destroy();
      if (isStream) {
        activeStreams.delete(id);
        sample("stream-close");
      }
    });
    req.once("aborted", () => upstream.destroy());
    req.pipe(upstream);
  });
  proxy.on("connection", (socket) => {
    downstreamSockets.add(socket);
    socket.once("close", () => downstreamSockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${proxy.address().port}`;
}

// Passive observation only: real fetch responses and incoming native BroadcastChannel
// messages. No injected job, mutation, stream frame, leader, or connection status.
function installObserver({ mode }) {
  if (mode === "worker") Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
  const tab = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  const state = (window.__sharedStreams = {
    tab,
    changes: [],
    jobs: [],
    received: [],
    errors: [],
    streams: 0,
    workers: 0,
  });
  function inspect(value, source, depth = 0) {
    if (!value || typeof value !== "object" || depth > 12) return;
    if (typeof value.id === "string" && typeof value.stage === "string" && typeof value.percent === "number")
      state.jobs.push({ source, job: value });
    if (typeof value.epoch === "string" && value.seq != null && Array.isArray(value.families))
      state.changes.push({ source, change: value });
    if (Array.isArray(value.errors)) state.errors.push(...value.errors);
    for (const item of Object.values(value)) inspect(item, source, depth + 1);
  }
  const NativeBroadcastChannel = window.BroadcastChannel;
  window.BroadcastChannel = class extends NativeBroadcastChannel {
    constructor(name) {
      super(name);
      this.addEventListener("message", ({ data }) => {
        state.received.push({ channel: name, at: Date.now() });
        inspect(data, "broadcast");
      });
    }
  };
  const NativeSharedWorker = window.SharedWorker;
  if (NativeSharedWorker)
    window.SharedWorker = class extends NativeSharedWorker {
      constructor(...args) {
        super(...args);
        state.workers++;
        this.port.addEventListener("message", ({ data }) => inspect(data, "worker"));
        this.port.start();
      }
    };
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname !== "/api/graphql/stream") return original(input, init);
    state.streams++;
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("x-shared-streams-tab", tab);
    const response = await original(input, { ...init, headers });
    if (response.ok) {
      const reader = response.clone().body.getReader();
      void (async () => {
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let boundary;
            while ((boundary = buffer.indexOf("\n\n")) >= 0) {
              const block = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              if (!block.includes("event: next")) continue;
              const data = block
                .split("\n")
                .find((line) => line.startsWith("data:"))
                ?.slice(5)
                .trim();
              if (data) inspect(JSON.parse(data), "sse");
            }
          }
        } catch {
          /* Owned browser close / deliberate offline test cancels the observation reader. */
        }
      })();
    }
    return response;
  };
}

async function stableSingleStream(label) {
  let candidate,
    since = 0;
  await expect
    .poll(
      () => {
        const identity = activeStreams.size === 1 ? [...activeStreams.keys()][0] : undefined;
        if (identity !== candidate || identity === undefined) {
          candidate = identity;
          since = Date.now();
        }
        return identity !== undefined && Date.now() - since >= 1_000;
      },
      { message: `${label}: wait for one settled SSE`, intervals: [100] },
    )
    .toBe(true);
  const samples = [];
  const end = Date.now() + 3_000;
  while (Date.now() < end) {
    checkInterrupted();
    const current = sample(label);
    samples.push(current);
    assert.equal(current.activeSSE, 1, `${label}: expected one upstream SSE, saw ${JSON.stringify(current)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // Request-open/close transitions are also checked; a brief second stream cannot
  // hide between our samples once this settled window starts.
  const transitions = history.filter((item) => item.at >= samples[0].at);
  assert.ok(
    transitions.every((item) => item.activeSSE === 1),
    `${label}: non-single SSE transition`,
  );
  return {
    label,
    samples: samples.length,
    maxSSE: Math.max(...samples.map((s) => s.activeSSE)),
    maxBrowserSockets: Math.max(...samples.map((s) => s.browserSockets)),
  };
}
async function graphql(page, query, variables) {
  return page.evaluate(
    async ({ query, variables }) => {
      const response = await fetch("/api/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables }),
      });
      const body = await response.json();
      if (!response.ok || body.errors) throw Error(JSON.stringify(body));
      return body.data;
    },
    { query, variables },
  );
}
async function verifyMutation(tabs, name) {
  const data = await graphql(
    tabs.at(-1),
    "mutation SharedStreamsCreateFolder($name: String!) { createFolder(kind: MINIATURE, name: $name) { revision { epoch seq } } }",
    { name },
  );
  const revision = data.createFolder.revision;
  for (const page of tabs)
    await page.waitForFunction(
      ({ epoch, seq }) =>
        window.__sharedStreams.changes.some(
          ({ change }) => change.epoch === epoch && BigInt(change.seq) >= BigInt(seq),
        ),
      revision,
    );
  return revision;
}
async function wishlist(page) {
  const response = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/graphql" &&
      response.request().postDataJSON()?.operationName === "WishlistPage",
  );
  const menu = page.getByRole("button", { name: "Open navigation", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("button", { name: "Wishlist", exact: true }).click();
  const body = await (await response).json();
  assert.ok(body.data?.wishlist, `Newest tab's WishlistPage must complete: ${JSON.stringify(body)}`);
  assert.ok(!body.errors, "WishlistPage GraphQL errors");
  await expect(page.getByRole("heading", { name: "Wishlist", exact: true, level: 1 })).toBeVisible();
}

async function runMode(mode, baseURL, port, setup) {
  const run = { mode, checks: [], errors: [] };
  results.modes.push(run);
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 1050 },
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(25_000);
  context.setDefaultNavigationTimeout(25_000);
  await context.addInitScript(installObserver, { mode });
  async function newTab() {
    const page = await context.newPage();
    pages.add(page);
    page.on("close", () => pages.delete(page));
    page.on("pageerror", (error) => run.errors.push(error.message));
    page.on("request", (request) => {
      if (["/api/state", "/api/changes"].includes(new URL(request.url()).pathname))
        run.errors.push("Removed snapshot/polling API requested");
    });
    return page;
  }
  try {
    const first = await newTab();
    await first.goto("/");
    await first.getByRole("textbox", { name: "Username", exact: true }).fill("shared-streams-fixture-owner");
    await first
      .locator(`input[autocomplete="${setup ? "new-password" : "current-password"}"]`)
      .fill("Synthetic-shared-streams-only-password-42");
    await first.getByRole("button", { name: setup ? "Create account" : "Sign in", exact: true }).click();
    await first.getByRole("heading", { name: "Workbench", exact: true, level: 1 }).waitFor();
    const capabilities = await first.evaluate(() => ({
      secure: isSecureContext,
      locks: !!navigator.locks,
      broadcast: !!window.BroadcastChannel,
      sharedWorker: !!window.SharedWorker,
    }));
    assert.equal(capabilities.locks, mode === "locks", `${mode} capability path must be exercised`);
    assert.equal(capabilities.broadcast, true);
    if (mode === "worker") assert.equal(capabilities.sharedWorker, true, "SharedWorker path required");
    run.capabilities = capabilities;
    assert.equal(
      capabilities.secure,
      mode === "locks",
      "Worker mode must be a genuinely insecure HTTP origin",
    );
    // The .test hostname maps to loopback, but is NOT a potentially trustworthy
    // origin. This exercises the same secure-context restrictions as LAN HTTP.
    const tabs = [first];
    for (let index = 1; index < 5; index++) {
      const page = await newTab();
      await page.goto("/");
      await page.getByRole("heading", { name: "Workbench", exact: true, level: 1 }).waitFor();
      tabs.push(page);
    }
    assert.equal(context.pages().length, 5);
    await wishlist(tabs.at(-1));
    run.checks.push(await stableSingleStream("five-tabs-newest-WishlistPage"));
    run.checks.push({
      label: "mutation-delivered-to-all-five",
      revision: await verifyMutation(tabs, `Synthetic ${mode} before handover`),
    });

    const previousStream = [...activeStreams.keys()][0];
    let closing = tabs[0];
    if (mode === "locks") {
      const owner = [...activeStreams.values()][0].tab;
      closing = (
        await Promise.all(
          tabs.map(async (page) => ({ page, tab: await page.evaluate(() => window.__sharedStreams.tab) })),
        )
      ).find((entry) => entry.tab === owner)?.page;
      assert.ok(closing, `Proxy must identify real stream-owning tab, saw ${owner}`);
    } else {
      assert.ok(
        await closing.evaluate(() => window.__sharedStreams.workers > 0),
        "No-locks path must create a real SharedWorker",
      );
    }
    await closing.close();
    tabs.splice(tabs.indexOf(closing), 1);
    run.checks.push(
      await stableSingleStream(
        mode === "locks" ? "leader-close-handover" : "worker-creator-close-preserves-stream",
      ),
    );
    if (mode === "worker")
      assert.ok(activeStreams.has(previousStream), "Closing worker creator must not restart the shared SSE");
    else
      assert.ok(!activeStreams.has(previousStream), "Web Locks leader close must transfer stream ownership");
    run.checks.push({
      label: "mutation-after-handover",
      revision: await verifyMutation(tabs, `Synthetic ${mode} after handover`),
    });

    // Install a tiny generated fixture; no network assets, personal catalog or heavy ZIP.
    const { zip } = await buildSyntheticPlugin({
      paints: 3,
      schemes: 0,
      templates: 0,
      images: 0,
      version: mode === "locks" ? "1.0.0" : "1.0.1",
    });
    const accepted = await tabs[0].evaluate(
      async (bytes) => {
        const response = await fetch("/api/catalog-sources", {
          method: "POST",
          headers: { "content-type": "application/zip" },
          body: new Uint8Array(bytes),
        });
        const body = await response.json();
        if (response.status !== 202 || !body.job) throw Error(JSON.stringify(body));
        return body.job;
      },
      [...zip],
    );
    for (const page of tabs)
      await page.waitForFunction(
        (id) => window.__sharedStreams.jobs.some(({ job }) => job.id === id && job.stage === "SUCCEEDED"),
        accepted.id,
      );
    // Join AFTER terminal publication. This fifth page must receive the current
    // plugin snapshot from the existing leader/worker, not wait for another job event.
    const late = await newTab();
    await late.goto("/");
    await late.getByRole("heading", { name: "Workbench", exact: true, level: 1 }).waitFor();
    tabs.push(late);
    await late.waitForFunction(
      ({ id, source }) =>
        window.__sharedStreams.jobs.some(
          (entry) => entry.source === source && entry.job.id === id && entry.job.stage === "SUCCEEDED",
        ),
      { id: accepted.id, source: mode === "locks" ? "broadcast" : "worker" },
    );
    assert.equal(
      await late.evaluate(() => window.__sharedStreams.streams),
      0,
      "Late follower must not open its own SSE to get latest plugin snapshot",
    );
    await wishlist(late);
    run.checks.push({ label: "late-follower-latest-plugin-snapshot", jobId: accepted.id });
    run.checks.push(await stableSingleStream("five-tabs-after-plugin"));

    // Real process loss: every follower must display disconnection and recover
    // without Retry/focus/reload; the proxy continues serving the same origin.
    await stopServer();
    for (const page of tabs)
      await expect(page.getByText("Connection lost. Reconnecting…", { exact: true })).toBeVisible();
    await startServer(port);
    for (const page of tabs)
      await expect(page.getByText("Connection lost. Reconnecting…", { exact: true })).toHaveCount(0);
    run.checks.push(await stableSingleStream("server-restart-reconnected"));
    run.checks.push({
      label: "mutation-after-reconnect",
      revision: await verifyMutation(tabs, `Synthetic ${mode} recovered`),
    });
    for (const page of tabs) {
      const state = await page.evaluate(() => ({
        errors: window.__sharedStreams.errors,
        tab: window.__sharedStreams.tab,
        streams: window.__sharedStreams.streams,
      }));
      assert.deepEqual(state.errors, [], `Observed GraphQL stream errors in ${state.tab}`);
    }
    assert.deepEqual(run.errors, [], "Browser errors");
    run.status = "PASS";
  } catch (error) {
    run.status = "FAIL";
    run.failure = error.stack ?? String(error);
    for (const [index, page] of context.pages().entries()) {
      try {
        await page.screenshot({
          path: path.join(artifacts, `${mode}-failure-${index + 1}.png`),
          timeout: 5_000,
        });
        await writeFile(
          path.join(artifacts, `${mode}-failure-${index + 1}.json`),
          JSON.stringify(
            await page.evaluate(() => ({
              url: location.href,
              body: document.body.innerText,
              observed: window.__sharedStreams,
            })),
            null,
            2,
          ),
        );
      } catch {
        /* Preserve the primary failure if a page already closed. */
      }
    }
    throw error;
  } finally {
    await context.close();
    await expect.poll(() => activeStreams.size).toBe(0);
  }
}

try {
  const port = await unusedPort();
  await startServer(port);
  const baseURL = await startProxy(port);
  results.origin = baseURL;
  browser = await chromium.launch({
    headless: true,
    timeout: 30_000,
    args: [
      "--disable-http2",
      "--no-proxy-server",
      "--host-resolver-rules=MAP paintwarden-streams.test 127.0.0.1",
    ],
  });
  results.chromium = browser.version();
  const modes = values.mode === "both" ? ["locks", "worker"] : [values.mode];
  await Promise.race([
    (async () => {
      for (const [index, mode] of modes.entries()) {
        checkInterrupted();
        const origin = mode === "worker" ? baseURL.replace("127.0.0.1", "paintwarden-streams.test") : baseURL;
        await runMode(mode, origin, port, index === 0);
      }
    })(),
    new Promise((_, reject) => {
      overallTimer = setTimeout(() => reject(Error("Shared streams gate exceeded 240s")), 240_000);
    }),
  ]);
  results.status = "PASS";
} catch (error) {
  results.status = "FAIL";
  results.failure = error.stack ?? String(error);
  process.exitCode = 1;
  for (const [index, page] of [...pages].entries()) {
    try {
      await page.screenshot({ path: path.join(artifacts, `failure-${index + 1}.png`), timeout: 5_000 });
      await writeFile(
        path.join(artifacts, `failure-${index + 1}.txt`),
        `URL: ${page.url()}\n${await page.locator("body").innerText({ timeout: 5_000 })}`,
      );
    } catch {
      /* Preserve the primary failure if a page already closed. */
    }
  }
} finally {
  clearTimeout(overallTimer);
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
  await browser?.close().catch(() => {});
  for (const socket of downstreamSockets) socket.destroy();
  for (const socket of upstreamSockets) socket.destroy();
  if (proxy) await new Promise((resolve) => proxy.close(resolve));
  await stopServer();
  results.finishedAt = new Date().toISOString();
  await writeFile(path.join(artifacts, "server.log"), logs);
  await writeFile(path.join(artifacts, "stream-counts.json"), JSON.stringify(history, null, 2));
  await writeFile(path.join(artifacts, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ ...results, artifacts }, null, 2));
}
