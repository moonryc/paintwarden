import type { Tab } from "./types";
import { useVaultStore } from "./store/hooks";

/** All beta entry points must use this registry, not their own storage/flags. */
export const BETA_FEATURES = {
  "paint-tools": { tab: "paint-tools", nameKey: "pages:toolsTitle" },
  "swatch-scan": { tab: null, nameKey: "components:scanTitle" },
} as const;
export type BetaFeatureId = keyof typeof BETA_FEATURES;

export function isBetaFeatureEnabled(feature: BetaFeatureId, betaFeatures: boolean): boolean {
  return feature in BETA_FEATURES && betaFeatures;
}

export function betaFeatureForTab(tab: Tab): BetaFeatureId | undefined {
  return (Object.keys(BETA_FEATURES) as BetaFeatureId[]).find((id) => BETA_FEATURES[id].tab === tab);
}

export function useBetaFeatureEnabled(feature: BetaFeatureId): boolean {
  const enabled = useVaultStore((s) => s.auth?.betaFeatures === true);
  return isBetaFeatureEnabled(feature, enabled);
}
