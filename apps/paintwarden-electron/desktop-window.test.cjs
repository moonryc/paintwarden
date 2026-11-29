const assert = require("node:assert/strict");
const { test } = require("node:test");
const { windowOptions, windowState, titleBarDoubleClick } = require("./desktop-window.cjs");
const colors = require("../../packages/vault-ui/src/dom/theme-shell.json");

test("native shell uses exactly the shared theme colors on every platform", () => {
  for (const platform of ["darwin", "win32", "linux"]) {
    const options = windowOptions(platform);
    assert.equal(options.backgroundColor, colors.canvas);
    assert.equal(options.titleBarStyle, platform === "darwin" ? "hiddenInset" : "hidden");
    if (platform === "darwin") {
      assert.deepEqual(options.trafficLightPosition, { x: 12, y: 12 });
      assert.equal(options.vibrancy, undefined);
      assert.equal(options.titleBarOverlay, undefined);
    } else {
      assert.deepEqual(options.titleBarOverlay, {
        color: colors.canvas,
        symbolColor: colors.inkSoft,
        height: 28,
      });
    }
  }
});

test("overlay controls stay legible against the app canvas, independently of OS appearance", () => {
  const luminance = (hex) => {
    const channels = hex.match(/[a-f\d]{2}/gi).map((channel) => parseInt(channel, 16) / 255);
    const linear = channels.map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  for (const platform of ["win32", "linux"]) {
    const { color, symbolColor } = windowOptions(platform).titleBarOverlay;
    const background = luminance(color);
    const foreground = luminance(symbolColor);
    assert.ok((Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05) >= 3);
  }
});

test("title double click follows macOS preference, including None and restored zoom", () => {
  for (const [action, maximized, expected] of [
    ["Minimize", false, "minimize"],
    ["None", false, undefined],
    ["Maximize", false, "maximize"],
    ["Maximize", true, "unmaximize"],
    ["", false, "maximize"],
  ]) {
    const calls = [];
    const window = { isMaximized: () => maximized };
    for (const method of ["minimize", "maximize", "unmaximize"]) window[method] = () => calls.push(method);
    titleBarDoubleClick(window, {
      getUserDefault: (key, type) => {
        assert.equal(key, "AppleActionOnDoubleClick");
        assert.equal(type, "string");
        return action;
      },
    });
    assert.deepEqual(calls, expected ? [expected] : []);
  }
});

test("focus and fullscreen state comes from the native window", () => {
  assert.deepEqual(windowState({ isFocused: () => false, isFullScreen: () => true }), {
    focused: false,
    fullScreen: true,
  });
});
