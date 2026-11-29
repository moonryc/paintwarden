// Build the site twice (default and PUBLIC_RELEASES_AVAILABLE=true), then run:
// REPORT_SITE_PRIVATE=/path/private REPORT_SITE_PUBLIC=/path/public node e2e/site-report-smoke.mjs
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright";

import { languages } from "../packages/paint-i18n/languages.ts";
import { pseudoResource } from "../packages/paint-i18n/pseudo.ts";
import { measureLayout } from "../scripts/i18n-layout-checks.mjs";

const evidence = process.env.REPORT_EVIDENCE || "/tmp/paintwarden-report-review/screenshots";
const testedLanguages = process.env.REPORT_LANGUAGES?.split(",") || [
  ...languages.map(({ code }) => code),
  "en-XA",
];
await mkdir(evidence, { recursive: true });
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};
async function serve(directory) {
  const root = path.resolve(directory);
  const server = http.createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      const file = path.resolve(root, `.${pathname.endsWith("/") ? pathname + "index.html" : pathname}`);
      if (!file.startsWith(root + path.sep)) throw new Error("Outside build");
      response.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
      response.end(await readFile(file));
    } catch {
      response.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
const browser = await chromium.launch({ headless: true });
try {
  for (const state of ["private", "public"]) {
    const directory = process.env[`REPORT_SITE_${state.toUpperCase()}`];
    assert.ok(directory, `REPORT_SITE_${state.toUpperCase()} is required`);
    const { server, origin } = await serve(directory);
    try {
      for (const language of testedLanguages) {
        const source = JSON.parse(
          await readFile(
            new URL(
              `../packages/paint-i18n/locales/${language === "en-XA" ? "en" : language}/site.json`,
              import.meta.url,
            ),
            "utf8",
          ),
        );
        const messages = language === "en-XA" ? pseudoResource(source) : source;
        for (const [device, viewport] of [
          ["desktop", { width: 1600, height: 1000 }],
          ["mobile", { width: 390, height: 844 }],
        ]) {
          const context = await browser.newContext({ viewport, locale: "en-US" });
          // An app link must override the previous website language.
          await context.addInitScript(() => localStorage.setItem("paintwarden-language", "fr"));
          const page = await context.newPage();
          const errors = [];
          page.on("pageerror", (error) => errors.push(error.message));
          await page.goto(`${origin}/report-a-bug/?lang=${language}`);
          await page.waitForFunction(
            (code) =>
              document.documentElement.lang === code &&
              !document.documentElement.hasAttribute("data-site-pending"),
            language,
          );
          await page
            .getByRole("heading", { level: 1, name: messages["report.title"], exact: true })
            .waitFor();
          assert.equal(await page.title(), messages["meta.reportTitle"]);
          assert.equal(await page.locator("main h2").count(), 5);
          assert.equal(await page.locator("main h3").count(), 3);
          const layout = await page.evaluate(measureLayout, Object.values(messages));
          assert.equal(layout.overflow, false, `${state}/${language}/${device}: horizontal overflow`);
          assert.deepEqual(layout.clipped, [], `${state}/${language}/${device}: clipped translations`);
          assert.deepEqual(errors, [], `${state}/${language}/${device}: browser errors`);
          assert.equal(
            await page
              .locator('img:not([loading="lazy"])')
              .evaluateAll((images) => images.every((image) => image.complete && image.naturalWidth > 0)),
            true,
            `${state}/${language}/${device}: broken images`,
          );
          assert.equal(
            await page.locator('main a[href*="github.com/moonryc/paintwarden/issues/new"]').count(),
            state === "public" ? 1 : 0,
          );
          assert.equal(
            await page.locator('main a[href*="security/advisories/new"]').count(),
            state === "public" ? 1 : 0,
          );
          if (["en", "de"].includes(language)) {
            await page.screenshot({
              path: path.join(evidence, `report-${state}-${language}-${device}.png`),
              fullPage: true,
            });
          }
          await context.close();
        }
      }
      // Language selection must update the link, not revert on refresh to its old query.
      const page = await browser.newPage();
      await page.goto(`${origin}/report-a-bug/?lang=de`);
      await page.waitForFunction(() => document.documentElement.lang === "de");
      await page.getByRole("combobox").click();
      await page.getByRole("option", { name: "English", exact: true }).click();
      await page.waitForFunction(() => document.documentElement.lang === "en");
      assert.equal(new URL(page.url()).searchParams.get("lang"), "en");
      await page.reload();
      await page.waitForFunction(() => document.documentElement.lang === "en");
      await page.close();
      console.log(
        `PASS report page ${state}: ${testedLanguages.length} locales, desktop/mobile, language links, gate, layout`,
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
} finally {
  await browser.close();
}
console.log(`Screenshots: ${evidence}`);
