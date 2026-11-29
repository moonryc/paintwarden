import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import shellColors from "../packages/vault-ui/src/dom/theme-shell.json" with { type: "json" };
import { expect } from "playwright/test";

export async function runTitleBarFlow(application, page, artifacts) {
  const result = {
    screenshots: [],
    pixels: [],
    appTheme: "dark (the app has no light theme; screenshots vary native appearance only)",
    limitations:
      "Hidden capturePage excludes native traffic-light pixels. Their native position is checked through BrowserWindow. Real pointer drag/OS zoom/fullscreen gestures require visible manual acceptance.",
  };
  const chrome = page.locator("[data-desktop-titlebar]");
  await expect(chrome).toHaveCount(1);
  const original = await application.evaluate(({ BrowserWindow, nativeTheme }) => {
    const window = BrowserWindow.getAllWindows()[0];
    return {
      size: window.getSize(),
      themeSource: nativeTheme.themeSource,
      title: window.getTitle(),
      buttons: process.platform === "darwin" ? window.getWindowButtonPosition() : undefined,
      background: window.getBackgroundColor(),
      visible: window.isVisible(),
    };
  });
  assert.equal(original.visible, false);
  assert.match(original.title, /Paintwarden/, "Native window metadata retains the product title");
  await expect(chrome).toHaveText("");
  assert.equal(original.background.toLowerCase(), shellColors.canvas);
  const height = process.platform === "darwin" ? "40px" : "28px";
  if (process.platform === "darwin") assert.deepEqual(original.buttons, { x: 12, y: 12 });
  result.native = original;
  try {
    for (const appearance of ["light", "dark"]) {
      const native = await application.evaluate(({ BrowserWindow, nativeTheme }, appearance) => {
        nativeTheme.themeSource = appearance;
        const window = BrowserWindow.getAllWindows()[0];
        return {
          themeSource: nativeTheme.themeSource,
          dark: nativeTheme.shouldUseDarkColors,
          background: window.getBackgroundColor(),
          visible: window.isVisible(),
        };
      }, appearance);
      assert.equal(native.themeSource, appearance);
      assert.equal(native.dark, appearance === "dark");
      assert.equal(native.visible, false);
      assert.equal(native.background.toLowerCase(), shellColors.canvas);
      // Flush renderer paints without ever ordering the window onscreen.
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      for (const width of [1440, 390]) {
        await application.evaluate(
          ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 800),
          width,
        );
        await expect(chrome).toHaveCSS("height", height);
        await expect(chrome).toHaveCSS("-webkit-app-region", "drag");
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect
          .poll(() =>
            page.evaluate(() =>
              getComputedStyle(document.documentElement).getPropertyValue("--desktop-sidebar-width").trim(),
            ),
          )
          .toBe(width >= 1024 ? "264px" : "0px");
        const dimensions = await page.evaluate(() => {
          const rootStyle = getComputedStyle(document.documentElement);
          const sidebar = document.querySelector("[data-app-sidebar]");
          return {
            viewport: document.documentElement.clientWidth,
            width: document.documentElement.scrollWidth,
            background: getComputedStyle(document.body).backgroundColor,
            drawer: rootStyle.getPropertyValue("--surface").trim(),
            inset: rootStyle.getPropertyValue("--desktop-titlebar-height"),
            sidebarWidth: parseFloat(rootStyle.getPropertyValue("--desktop-sidebar-width")) || 0,
            sidebarTop: sidebar?.getBoundingClientRect().top,
            sidebarPadding: sidebar ? getComputedStyle(sidebar).paddingTop : null,
            scrollbarTop: getComputedStyle(document.documentElement, "::-webkit-scrollbar-track").marginTop,
            bodyPadding: getComputedStyle(document.body).paddingTop,
          };
        });
        assert.ok(dimensions.width <= dimensions.viewport, "No document horizontal overflow");
        assert.equal(dimensions.inset, height);
        assert.equal(dimensions.bodyPadding, height, "Document content clears the native drag region");
        assert.equal(dimensions.scrollbarTop, height, "Document scrollbar track starts below native chrome");
        if (dimensions.sidebarWidth) {
          assert.equal(dimensions.sidebarTop, 0, "Sidebar background extends to window top");
          assert.equal(dimensions.sidebarPadding, height, "Sidebar controls clear traffic lights");
        }
        await expect(chrome).toHaveText("");
        const appTop = await page.locator("#root").evaluate((root) => root.getBoundingClientRect().top);
        assert.ok(appTop >= parseInt(height, 10), "App content starts below the draggable native chrome");
        assert.equal(dimensions.drawer, shellColors.surface);
        await expect(chrome).toHaveCSS(
          "background-color",
          `rgb(${shellColors.canvas
            .slice(1)
            .match(/../g)
            .map((hex) => parseInt(hex, 16))
            .join(", ")})`,
        );
        assert.equal(dimensions.background, "rgb(32, 32, 32)");
        const capture = await application.evaluate(async ({ BrowserWindow }, dimensions) => {
          const window = BrowserWindow.getAllWindows()[0];
          if (window.isVisible()) throw new Error("E2E window must stay hidden");
          const image = await window.webContents.capturePage({
            x: 0,
            y: 0,
            width: window.getContentSize()[0],
            height: 260,
          });
          const bytes = image.toBitmap();
          const size = image.getSize();
          const top = parseFloat(dimensions.inset);
          // Paired points above/below the old strip seam, clear of native controls,
          // logos, typography and dividers. The sidebar has its own surface token.
          const samples = [
            { x: dimensions.sidebarWidth + 20, y: 12, token: "canvas" },
            { x: dimensions.sidebarWidth + 20, y: top + 2, token: "canvas" },
            { x: size.width - 6, y: 12, token: "canvas" },
            ...(dimensions.sidebarWidth
              ? [
                  { x: 100, y: 12, token: "surface" },
                  { x: 100, y: top + 2, token: "surface" },
                ]
              : []),
          ];
          const pixels = samples.map((sample) => {
            const offset = (sample.y * size.width + sample.x) * 4;
            return { ...sample, bgra: [...bytes.subarray(offset, offset + 4)] };
          });
          return { png: image.toPNG().toString("base64"), size, pixels };
        }, dimensions);
        for (const pixel of capture.pixels) {
          const expected = shellColors[pixel.token]
            .slice(1)
            .match(/../g)
            .map((hex) => parseInt(hex, 16))
            .reverse();
          assert.deepEqual(
            pixel.bgra,
            [...expected, 255],
            `Seam-free ${pixel.token} at ${pixel.x},${pixel.y} (BGRA)`,
          );
        }
        const screenshot = path.join(artifacts, `titlebar-native-${appearance}-${width}.png`);
        await writeFile(screenshot, Buffer.from(capture.png, "base64"));
        result.screenshots.push(screenshot);
        result.pixels.push({ nativeAppearance: appearance, width, pixels: capture.pixels, dimensions });
      }
    }
  } finally {
    await application.evaluate(({ BrowserWindow, nativeTheme }, original) => {
      nativeTheme.themeSource = original.themeSource;
      BrowserWindow.getAllWindows()[0].setSize(...original.size);
    }, original);
  }
  // Exercise state IPC without entering a Space or ordering a hidden test window
  // onscreen. Native zoom/minimize preference routing has separate unit tests.
  for (const fullScreen of [true, false]) {
    await application.evaluate(({ BrowserWindow }, fullScreen) => {
      const window = BrowserWindow.getAllWindows()[0];
      const original = window.isFullScreen;
      window.isFullScreen = () => fullScreen;
      window.emit(fullScreen ? "enter-full-screen" : "leave-full-screen");
      window.isFullScreen = original;
    }, fullScreen);
    await expect(chrome).toHaveCount(fullScreen ? 0 : 1);
    await expect(page.locator("html")).toHaveCSS("--desktop-titlebar-height", fullScreen ? "0px" : height);
  }
  for (const focused of [true, false]) {
    await application.evaluate(({ BrowserWindow }, focused) => {
      const window = BrowserWindow.getAllWindows()[0];
      const original = window.isFocused;
      window.isFocused = () => focused;
      window.emit(focused ? "focus" : "blur");
      window.isFocused = original;
    }, focused);
    await expect(chrome).toHaveCount(1);
    await expect(chrome).toHaveText("");
  }
  return result;
}
