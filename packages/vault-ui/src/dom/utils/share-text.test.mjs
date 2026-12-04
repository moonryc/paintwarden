import assert from "node:assert/strict";
import { test } from "node:test";

import { shareText } from "./share-text.ts";

const data = { title: "Shopping list", text: "Paint one\nPaint two" };
function setup({ secure = true, share, canShare, writeText, copied = false } = {}) {
  const calls = [];
  const field = {
    style: {},
    setAttribute: () => {},
    select: () => calls.push("select"),
    remove: () => calls.push("remove"),
  };
  const document = {
    createElement: (tag) => {
      assert.equal(tag, "textarea");
      return field;
    },
    body: { appendChild: () => calls.push("append") },
    execCommand: (command) => {
      calls.push(command);
      return copied;
    },
  };
  return {
    environment: { secure, navigator: { share, canShare, clipboard: writeText && { writeText } }, document },
    calls,
    field,
  };
}

test("insecure HTTP skips modern APIs and copies with a temporary selected textarea", async () => {
  const { environment, calls, field } = setup({
    secure: false,
    share: () => assert.fail("insecure sharing must not run"),
    writeText: () => assert.fail("insecure clipboard must not run"),
    copied: true,
  });
  assert.equal(await shareText(data, true, environment), "copied");
  assert.equal(field.value, data.text);
  assert.equal(field.readOnly, true);
  assert.equal(field.tabIndex, -1);
  assert.deepEqual(calls, ["append", "select", "copy", "remove"]);
});

test("secure native sharing uses canShare and does not copy", async () => {
  const { environment, calls } = setup({
    canShare: (value) => {
      assert.deepEqual(value, data);
      return true;
    },
    share: async (value) => assert.deepEqual(value, data),
    writeText: () => assert.fail("native share succeeded"),
  });
  assert.equal(await shareText(data, true, environment), "shared");
  assert.deepEqual(calls, []);
});

test("native sharing works when canShare is unavailable", async () => {
  const { environment } = setup({ share: async () => {} });
  assert.equal(await shareText(data, true, environment), "shared");
});

test("native share abort is a cancellation, not a clipboard attempt", async () => {
  const { environment, calls } = setup({
    share: async () => {
      throw new DOMException("Cancelled", "AbortError");
    },
    writeText: () => assert.fail("cancelled sharing must not copy"),
  });
  assert.equal(await shareText(data, true, environment), "cancelled");
  assert.deepEqual(calls, []);
});

test("canShare false falls through to the clipboard", async () => {
  const { environment, calls } = setup({
    canShare: () => false,
    share: () => assert.fail("unsupported data must not be shared"),
    writeText: async (text) => assert.equal(text, data.text),
  });
  assert.equal(await shareText(data, true, environment), "copied");
  assert.deepEqual(calls, []);
});

test("native share failure falls through to the clipboard", async () => {
  const { environment } = setup({
    share: async () => {
      throw new Error("Policy denied");
    },
    writeText: async (text) => assert.equal(text, data.text),
  });
  assert.equal(await shareText(data, true, environment), "copied");
});

test("explicit copy never opens native sharing", async () => {
  const { environment } = setup({
    share: () => assert.fail("copy action must not share"),
    writeText: async (text) => assert.equal(text, data.text),
  });
  assert.equal(await shareText(data, false, environment), "copied");
});

test("clipboard denial falls back to legacy copying", async () => {
  const { environment, calls } = setup({
    writeText: async () => {
      throw new DOMException("Denied", "NotAllowedError");
    },
    copied: true,
  });
  assert.equal(await shareText(data, true, environment), "copied");
  assert.deepEqual(calls, ["append", "select", "copy", "remove"]);
});

test("absent clipboard and failed legacy copy request a visible fallback", async () => {
  const { environment, calls } = setup({ secure: false });
  assert.equal(await shareText(data, true, environment), "fallback");
  assert.deepEqual(calls, ["append", "select", "copy", "remove"]);
});

test("legacy exceptions and missing execCommand still clean up and request fallback", async () => {
  for (const execCommand of [
    undefined,
    () => {
      throw new Error("Denied");
    },
  ]) {
    const { environment, calls } = setup();
    environment.document.execCommand = execCommand;
    assert.equal(await shareText(data, true, environment), "fallback");
    assert.equal(calls.at(-1), "remove");
  }
});
