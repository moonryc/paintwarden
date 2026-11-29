import ArrowForward from "@mui/icons-material/ArrowForward";
import { Box, Button, Container, Typography } from "@mui/material";
import type { ReactNode } from "react";

import { PageIntro, Surface } from "../components/primitives";
import { siteT as t, type SiteKey } from "../i18n";
import { bugReport, issues, releasesAvailable, securityAdvisory, securityPolicy } from "../links";

const paragraph = { color: "var(--ink-soft)", lineHeight: 1.75, mt: 2 };

function GuideSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Surface component="section" aria-labelledby={id} sx={{ p: { xs: 3, md: 4 }, minWidth: 0 }}>
      <Typography
        id={id}
        component="h2"
        sx={{ fontSize: { xs: 23, md: 28 }, fontWeight: 600, scrollMarginTop: 160 }}
      >
        {title}
      </Typography>
      {children}
    </Surface>
  );
}

function GuideList({ items }: { items: SiteKey[] }) {
  return (
    <Box component="ul" sx={{ ...paragraph, mb: 0, pl: 2.5, display: "grid", gap: 1.5 }}>
      {items.map((key) => (
        <li key={key}>{t(key)}</li>
      ))}
    </Box>
  );
}

function LogHeading({ children }: { children: ReactNode }) {
  return (
    <Typography component="h3" sx={{ mt: 4, fontSize: 20, fontWeight: 600 }}>
      {children}
    </Typography>
  );
}

function PublicLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      variant="outlined"
      endIcon={<ArrowForward />}
    >
      {children}
    </Button>
  );
}

export function ReportBugPage() {
  return (
    <Container maxWidth="lg">
      {/* The intro shares the guide's column so headings and cards line up. */}
      <Box sx={{ maxWidth: 900, mx: "auto" }}>
        <PageIntro eyebrow={t("report.eyebrow")} title={t("report.title")} description={t("report.intro")} />
      </Box>
      <Box sx={{ display: "grid", gap: 3, maxWidth: 900, mx: "auto" }}>
        <GuideSection id="before" title={t("report.beforeTitle")}>
          {/* Existing issues can only be checked once public reporting is open. */}
          <GuideList items={releasesAvailable ? ["report.update", "report.search"] : ["report.update"]} />
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2, mt: 3 }}>
            <Button href="/download/" variant="outlined" endIcon={<ArrowForward />}>
              {t("report.releaseLink")}
            </Button>
            {releasesAvailable && <PublicLink href={issues}>{t("report.issuesLink")}</PublicLink>}
          </Box>
        </GuideSection>
        <GuideSection id="report" title={t("report.reportTitle")}>
          <Typography sx={paragraph}>{t("report.entry")}</Typography>
          <GuideList items={["report.include", "report.steps", "report.screenshots"]} />
          {releasesAvailable ? (
            <Box sx={{ mt: 3 }}>
              <PublicLink href={bugReport}>{t("report.formLink")}</PublicLink>
            </Box>
          ) : (
            <Typography sx={paragraph}>{t("report.gated")}</Typography>
          )}
        </GuideSection>
        <GuideSection id="logs" title={t("report.logsTitle")}>
          <LogHeading>{t("report.desktopTitle")}</LogHeading>
          <GuideList items={["report.desktopBundle", "report.desktopLogs", "report.remoteLogs"]} />
          <LogHeading>{t("report.browserTitle")}</LogHeading>
          <GuideList items={["report.browserBundle", "report.compose"]} />
          <Box
            component="pre"
            sx={{
              m: 0,
              mt: 2,
              p: 2,
              maxWidth: "100%",
              overflowX: "auto",
              borderRadius: 2,
              bgcolor: "var(--sunken)",
              border: "1px solid var(--line)",
              fontSize: 13,
              lineHeight: 1.6,
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
            }}
          >
            {/* i18n-allow: technical command, not translated */}
            <code>docker compose logs --tail=200 paintwarden</code>
          </Box>
          <LogHeading>{t("report.crashTitle")}</LogHeading>
          <GuideList
            items={["report.details", "report.crashLocation", "report.dataLocation", "report.crashPrivacy"]}
          />
        </GuideSection>
        <GuideSection id="privacy" title={t("report.privacyTitle")}>
          <GuideList items={["report.public", "report.never"]} />
          <Button href="/privacy.md" variant="outlined" endIcon={<ArrowForward />} sx={{ mt: 3 }}>
            {t("report.privacyLink")}
          </Button>
        </GuideSection>
        <GuideSection id="security" title={t("report.securityTitle")}>
          <Typography sx={paragraph}>{t("report.security")}</Typography>
          {releasesAvailable ? (
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2, mt: 3 }}>
              <PublicLink href={securityAdvisory}>{t("report.securityLink")}</PublicLink>
              <PublicLink href={securityPolicy}>{t("report.policyLink")}</PublicLink>
            </Box>
          ) : (
            <Typography sx={paragraph}>{t("report.securityGated")}</Typography>
          )}
        </GuideSection>
      </Box>
    </Container>
  );
}
