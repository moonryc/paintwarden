import { Button, Stack } from "@mui/material";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { type BetaFeatureId, BETA_FEATURES, useBetaFeatureEnabled } from "../beta-features";
import { useVaultStore } from "../store/hooks";
import { PageHeader } from "./PageHeader";

/** Route/overlay guard. Disabled content is not mounted and cannot fetch or mutate. */
export function BetaFeature({ feature, children }: { feature: BetaFeatureId; children: ReactNode }) {
  const enabled = useBetaFeatureEnabled(feature);
  const go = useVaultStore((s) => s.go);
  const { t, i18n } = useTranslation("pages");
  if (enabled) return children;
  return (
    <Stack spacing={2} sx={{ alignItems: "flex-start" }}>
      <PageHeader
        eyebrow={t("settingsBetaFeatures")}
        title={t("betaFeatureTitle", { feature: i18n.t(BETA_FEATURES[feature].nameKey) })}
        body={t("betaFeatureDescription")}
      />
      <Button variant="contained" onClick={() => go("settings")}>
        {t("betaFeatureSettings")}
      </Button>
    </Stack>
  );
}
