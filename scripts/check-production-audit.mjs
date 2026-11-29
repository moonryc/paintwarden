import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const severities = ["info", "low", "moderate", "high", "critical"];
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" && value.length > 0;
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
function requireShape(condition, message) {
  if (!condition) throw new Error(message);
}
function keysAre(value, keys) {
  return object(value) && Object.keys(value).every((key) => keys.includes(key));
}

// No production advisory exceptions remain after the Node/Astro upgrade.
export function checkProductionAudit(report) {
  requireShape(
    keysAre(report, ["auditReportVersion", "vulnerabilities", "metadata"]) &&
      report.auditReportVersion === 2 &&
      object(report.vulnerabilities) &&
      keysAre(report.metadata, ["vulnerabilities", "dependencies"]),
    "Invalid npm audit report (or audit returned an error).",
  );
  const counts = report.metadata.vulnerabilities;
  requireShape(
    keysAre(counts, [...severities, "total"]) &&
      [...severities, "total"].every((key) => integer(counts[key])) &&
      counts.total === severities.reduce((sum, key) => sum + counts[key], 0) &&
      counts.total === Object.keys(report.vulnerabilities).length,
    "Invalid npm audit vulnerability counts.",
  );
  requireShape(
    keysAre(report.metadata.dependencies, ["prod", "dev", "optional", "peer", "peerOptional", "total"]) &&
      ["prod", "dev", "optional", "peer", "peerOptional", "total"].every((key) =>
        integer(report.metadata.dependencies[key]),
      ),
    "Invalid npm audit dependency metadata.",
  );
  requireShape(
    counts.total === 0,
    `Unreviewed production vulnerabilities: ${Object.keys(report.vulnerabilities).join(", ")}.`,
  );
  return { vulnerablePackages: 0, acceptedAdvisories: [] };
}

export function checkAuditResult(result) {
  requireShape(
    !result.error && !result.signal && [0, 1].includes(result.status),
    `npm audit failed: ${result.error?.message || result.signal || result.stderr || result.status}.`,
  );
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    throw new Error("npm audit did not return valid JSON.");
  }
  const checked = checkProductionAudit(report);
  requireShape(
    result.status === (checked.vulnerablePackages ? 1 : 0),
    "npm audit exit status does not match its report.",
  );
  return checked;
}

function main() {
  requireShape(text(process.env.npm_execpath), "Run this check with npm run audit:production.");
  // Invoke the npm JavaScript CLI with Node, not a shell/npm.cmd, on every platform.
  const result = spawnSync(process.execPath, [process.env.npm_execpath, "audit", "--omit=dev", "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const checked = checkAuditResult(result);
  console.log(`Production audit: ${checked.vulnerablePackages} vulnerable package(s).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`Production audit FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
