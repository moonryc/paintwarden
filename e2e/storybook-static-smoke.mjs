// Run after npm run storybook:build. Dev/Vitest do not exercise production chunk ordering.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../packages/vault-ui/dist/storybook/", import.meta.url));
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
};
const server = http.createServer(async (request, response) => {
  try {
    const file = path.resolve(root, `.${new URL(request.url, "http://localhost").pathname}`);
    if (!file.startsWith(root)) throw new Error("Outside build directory");
    response.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
    response.end(await readFile(file));
  } catch {
    response.writeHead(404).end();
  }
});
let browser;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await chromium.launch({ headless: true });
  for (const [id, mode, selector] of [
    ["components-crashscreen--default", "story", "#storybook-root"],
    ["components-crashscreen--docs", "docs", "#storybook-docs"],
  ]) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/iframe.html?id=${id}&viewMode=${mode}`);
    await page.waitForFunction(
      (target) => document.querySelector(target)?.textContent?.includes("Something went wrong"),
      selector,
    );
    assert.deepEqual(errors, [], `${mode} must render without page errors`);
    await page.close();
    console.log(`PASS static Storybook ${mode}`);
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
