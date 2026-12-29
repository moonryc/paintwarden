import { spawn } from "node:child_process";
import { mkdir, mkdtemp, open, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const overlapping = ["default", "scheme-ranking", "scan-aggregate", "connection-recovery"];
// Deliberate short response/keystroke windows must not compete with other gates.
const timingSensitive = ["autocomplete-search", "no-refetch-loading"];
const serialOrder = [
  "default",
  "scheme-ranking",
  "scan-aggregate",
  ...timingSensitive,
  "connection-recovery",
];
const serial = process.argv.includes("--serial") || Boolean(process.env.E2E_CPU_THROTTLE_RATE);
const artifactParent = process.env.E2E_ARTIFACTS_DIR;
if (artifactParent) await mkdir(artifactParent, { recursive: true });
const artifacts = await mkdtemp(
  artifactParent
    ? path.join(path.resolve(artifactParent), "run-")
    : path.join(os.tmpdir(), "paintwarden-browser-suite-"),
);
const script = fileURLToPath(new URL("./browser-smoke.mjs", import.meta.url));
const children = new Set();
const outcomes = [];
let interrupted;
function interrupt(signal) {
  interrupted ??= signal;
  for (const child of children) child.kill("SIGTERM");
}
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);

async function run(gate) {
  const started = performance.now();
  const logPath = path.join(artifacts, `${gate}.log`);
  try {
    const log = await open(logPath, "w");
    let status;
    try {
      if (interrupted) return;
      console.log(`START ${gate}`);
      const args = gate === "default" ? [] : [`--${gate}`];
      const child = spawn(process.execPath, [script, ...args], {
        env: { ...process.env, E2E_ARTIFACTS_DIR: artifacts },
        stdio: ["ignore", log.fd, log.fd],
      });
      children.add(child);
      status = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve(signal ?? code));
      }).finally(() => children.delete(child));
    } finally {
      await log.close();
    }
    const elapsed = ((performance.now() - started) / 1_000).toFixed(2);
    const output = await readFile(logPath, "utf8");
    // Print each gate's output as a block (including its results JSON), not interleaved.
    console.log(`${gate} output (${logPath}):\n${output.trimEnd()}`);
    const passed = status === 0;
    outcomes.push(passed);
    console.log(`${passed ? "PASS" : "FAIL"} ${gate} (${elapsed}s, exit ${status})`);
  } catch (error) {
    outcomes.push(false);
    console.error(`FAIL ${gate} (${logPath}):`, error);
  }
}

console.log(`Browser suite: ${serial ? "serial" : "parallel"}; artifacts: ${artifacts}`);
if (serial) {
  for (const gate of serialOrder) await run(gate);
} else {
  await Promise.all(overlapping.map(run));
  for (const gate of timingSensitive) await run(gate);
}
const passed = outcomes.filter(Boolean).length;
const failed = outcomes.length - passed;
const notRun = serialOrder.length - outcomes.length;
console.log(`Browser suite: ${passed} passed, ${failed} failed, ${notRun} not run`);
process.exitCode = interrupted === "SIGINT" ? 130 : interrupted ? 143 : failed || notRun ? 1 : 0;
