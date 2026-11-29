const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const { PREFIX, projectDesktopCrash, createCrashRecorder } = require("./desktop-crash.cjs");

const time = "2026-11-29T18:43:00.000Z";
test("records renderer, child and unresponsive events without arbitrary Electron details", () => {
  const app = new EventEmitter();
  const window = new EventEmitter();
  const lines = [];
  const recorder = createCrashRecorder(app, { write: (line) => lines.push(line) }, () => new Date(time));
  recorder.trackWindow(window);
  const privateDetails = {
    url: "https://PRIVATE/?token=PRIVATE",
    name: "PRIVATE",
    serviceName: "PRIVATE",
    reason: "crashed",
    exitCode: 139,
    type: "GPU",
  };
  app.emit("render-process-gone", {}, { getURL: () => privateDetails.url }, privateDetails);
  app.emit("child-process-gone", {}, privateDetails);
  window.emit("unresponsive", privateDetails);
  assert.deepEqual(
    lines.map((line) => JSON.parse(line.slice(PREFIX.length))),
    [
      { event: "render-process-gone", time, reason: "crashed", exitCode: 139 },
      { event: "child-process-gone", time, reason: "crashed", exitCode: 139, processType: "GPU" },
      { event: "unresponsive", time },
    ],
  );
  assert.ok(lines.every((line) => line.startsWith(PREFIX) && line.endsWith("\n")));
  assert.ok(!lines.join("").includes("PRIVATE"));
});

test("future details fail closed and log write failure cannot throw from event callbacks", () => {
  assert.deepEqual(
    projectDesktopCrash({
      event: "child-process-gone",
      reason: "PRIVATE",
      processType: "PRIVATE",
      exitCode: "PRIVATE",
      time: "PRIVATE",
      url: "PRIVATE",
    }),
    { event: "child-process-gone", reason: "unknown", processType: "Unknown" },
  );
  assert.equal(projectDesktopCrash({ event: "PRIVATE" }), null);
  const app = new EventEmitter();
  const window = new EventEmitter();
  createCrashRecorder(app, {
    write() {
      throw new Error("disk full");
    },
  }).trackWindow(window);
  assert.doesNotThrow(() => app.emit("render-process-gone", {}, {}, { reason: "oom" }));
  assert.doesNotThrow(() => app.emit("child-process-gone", {}, { reason: "killed" }));
  assert.doesNotThrow(() => window.emit("unresponsive"));
});
