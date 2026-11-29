import assert from "node:assert/strict";
import { test } from "node:test";

import { betaFeatureForTab, BETA_FEATURES, isBetaFeatureEnabled } from "../beta-features";
import { createVaultStore } from "../store/vault-store";

void test("every registered beta feature is off by default and shares the explicit opt-in", () => {
  const store = createVaultStore();
  assert.equal(store.getState().auth?.betaFeatures === true, false);
  for (const feature of Object.keys(BETA_FEATURES) as (keyof typeof BETA_FEATURES)[]) {
    assert.equal(isBetaFeatureEnabled(feature, false), false);
    assert.equal(isBetaFeatureEnabled(feature, true), true);
  }
  assert.equal(betaFeatureForTab("paint-tools"), "paint-tools");
  assert.equal(betaFeatureForTab("paints"), undefined);
  assert.equal(betaFeatureForTab("settings"), undefined);
});

void test("a saved beta preference refreshes after an older status read, never adopting its stale value", async (t) => {
  let releaseOldStatus!: (response: Response) => void;
  const oldStatus = new Promise<Response>((resolve) => {
    releaseOldStatus = resolve;
  });
  const auth = { setupRequired: false, requireSignIn: false, authenticated: true, username: "painter" };
  let reads = 0;
  let enabled = false;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/beta-features") {
      enabled = (JSON.parse(init?.body as string) as { betaFeatures: boolean }).betaFeatures;
      return Response.json({ ok: true, betaFeatures: enabled });
    }
    assert.equal(url, "/api/auth/status");
    reads += 1;
    return reads === 1 ? oldStatus : Response.json({ ...auth, betaFeatures: enabled });
  });
  const store = createVaultStore();
  const checking = store.getState().checkServer();
  const saving = store.getState().api("/api/auth/beta-features", {
    method: "POST",
    body: JSON.stringify({ betaFeatures: true }),
  });
  releaseOldStatus(Response.json({ ...auth, betaFeatures: false }));
  await Promise.all([checking, saving]);
  assert.equal(reads, 2);
  assert.equal(store.getState().auth?.betaFeatures, true);
  assert.equal(store.getState().authError, "");
});
