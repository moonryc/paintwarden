import assert from "node:assert/strict";
import test from "node:test";
import { checkAuditResult, checkProductionAudit } from "./check-production-audit.mjs";

function fixture() {
  return {
    auditReportVersion: 2,
    vulnerabilities: {},
    metadata: {
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 },
      dependencies: { prod: 1, dev: 1, optional: 0, peer: 0, peerOptional: 0, total: 2 },
    },
  };
}
function checked(report, status = 0) {
  return checkAuditResult({ stdout: JSON.stringify(report), status });
}

test("clean production audit passes without exceptions or mutation", () => {
  const report = fixture();
  const before = structuredClone(report);
  assert.deepEqual(checked(report), { vulnerablePackages: 0, acceptedAdvisories: [] });
  assert.deepEqual(report, before);
});

test("every production vulnerability fails, including formerly exempt Astro and picomatch", () => {
  for (const name of ["astro", "picomatch", "new-runtime-dependency"])
    for (const severity of ["info", "low", "moderate", "high", "critical"]) {
      const report = fixture();
      report.vulnerabilities[name] = { name, severity, via: [] };
      report.metadata.vulnerabilities[severity] = 1;
      report.metadata.vulnerabilities.total = 1;
      assert.throws(() => checked(report, 1), /Unreviewed production vulnerabilities/);
    }
});

test("missing, inconsistent or extra metadata cannot hide vulnerabilities", () => {
  for (const mutate of [
    (report) => delete report.metadata,
    (report) => delete report.metadata.vulnerabilities,
    (report) => (report.metadata.dependencies = null),
    (report) => (report.metadata.dependencies = {}),
    (report) => (report.metadata.vulnerabilities.total = 1),
    (report) => (report.metadata.vulnerabilities.high = 1),
    (report) => (report.metadata.vulnerabilities.total = "0"),
    (report) => delete report.metadata.vulnerabilities.low,
    (report) => (report.vulnerabilities.astro = {}),
    (report) => (report.unknown = true),
    (report) => (report.error = { code: "ENOTFOUND" }),
  ]) {
    const report = fixture();
    mutate(report);
    assert.throws(() => checked(report), /Invalid npm audit/);
  }
  for (const report of [null, [], {}, { auditReportVersion: 1 }])
    assert.throws(() => checkProductionAudit(report), /Invalid npm audit/);
});

test("command errors, non-audit exit codes, signals and malformed JSON fail", () => {
  for (const result of [
    { status: 2, stderr: "Registry unavailable" },
    { status: null },
    { status: 0, error: new Error("spawn failed") },
    { status: 0, signal: "SIGTERM" },
  ])
    assert.throws(
      () => checkAuditResult({ stdout: JSON.stringify(fixture()), ...result }),
      /npm audit failed/,
    );
  for (const stdout of ["", "not JSON", "{", "npm warning\n{}"])
    assert.throws(() => checkAuditResult({ stdout, status: 0 }), /valid JSON/);
});

test("exit status must match the clean report", () => {
  assert.throws(() => checked(fixture(), 1), /exit status/);
});
