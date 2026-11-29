import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { miniatures, vault } from "./storybook/fixtures";
import { mockApi } from "./storybook/mock-api";
import Vault from "./Vault";

const meta = {
  title: "App/Beta features",
  render: () => <Vault />,
  decorators: [mockApi()],
  parameters: { fullBleed: true },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
type Canvas = ReturnType<typeof within>;

// These stories use the app's real store and REST actions. Only the server is a fixture:
// toggles write to the mock server, then refresh auth just as they do outside Storybook.
const betaViewports = {
  viewport: {
    options: {
      phone390: { name: "Phone 390", styles: { width: "390px", height: "844px" } },
      desktop1440: { name: "Desktop 1440", styles: { width: "1440px", height: "1050px" } },
    },
  },
};
const desktopViewport = { viewport: { value: "desktop1440", isRotated: false } };
const phoneViewport = { viewport: { value: "phone390", isRotated: false } };

function startAt(hash: string) {
  return () => {
    const previous = window.location.href;
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${hash}`);
    return () => window.history.replaceState(null, "", previous);
  };
}

async function navigation(canvas: Canvas) {
  const menu = canvas.queryByRole("button", { name: "Open navigation" });
  if (menu) await userEvent.click(menu);
  const nav = await within(document.body).findByRole("navigation", { name: "Primary" });
  return within(nav.parentElement ?? nav);
}

const betaOffNavigation: Story = {
  parameters: { ...betaViewports, betaFeatures: false },
  globals: desktopViewport,
  beforeEach: startAt(""),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("heading", { level: 2, name: /Workbench/ });
    const panel = await navigation(canvas);
    await expect(panel.queryByRole("button", { name: /Paint Tools/ })).not.toBeInTheDocument();
    await expect(panel.queryByText("Beta", { exact: true })).not.toBeInTheDocument();
    await expect(panel.getByRole("button", { name: /Data & settings/ })).toBeVisible();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const BetaOffNavigation: Story = betaOffNavigation;
export const BetaOffNavigationMobile: Story = { ...betaOffNavigation, globals: phoneViewport };

const betaOffDirectLink: Story = {
  parameters: { ...betaViewports, betaFeatures: false },
  globals: desktopViewport,
  beforeEach: startAt("#paint-tools"),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("heading", { name: "Paint Tools is a beta feature" })).toBeVisible();
    await expect(canvas.getByText(/Your saved data is kept when beta features are off/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Open Settings" })).toBeEnabled();
    await expect(canvas.queryByRole("heading", { name: "Paint Tools Beta" })).not.toBeInTheDocument();
    await expect(canvas.queryByRole("combobox")).not.toBeInTheDocument();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const BetaOffDirectLink: Story = betaOffDirectLink;
export const BetaOffDirectLinkMobile: Story = { ...betaOffDirectLink, globals: phoneViewport };
export const BetaDirectLinkOpensSettings: Story = {
  ...betaOffDirectLink,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Open Settings" }));
    await waitFor(() =>
      expect(canvas.getByRole("heading", { level: 2, name: /Data & settings/ })).toBeVisible(),
    );
    await expect(canvas.getByRole("switch", { name: "Beta features" })).not.toBeChecked();
  },
};

async function expectServerBetaPreference(enabled: boolean) {
  const response = await fetch("/api/auth/status", { cache: "no-store" });
  await expect(response.ok).toBe(true);
  await expect((await response.json()) as { betaFeatures: boolean }).toMatchObject({ betaFeatures: enabled });
}

export const BetaSettingsPersistence: Story = {
  parameters: { ...betaViewports, betaFeatures: false },
  globals: desktopViewport,
  beforeEach: startAt("#settings"),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("heading", { level: 2, name: /Data & settings/ });
    const toggle = await canvas.findByRole("switch", { name: "Beta features" });
    await expect(toggle).not.toBeChecked();
    await expect(canvas.getByText("Try features that are still in development")).toBeVisible();
    await expectServerBetaPreference(false);
    // Enable, disable, and enable again: no local-only flag can pass these server reads.
    for (const enabled of [true, false, true]) {
      await userEvent.click(toggle);
      await waitFor(() => expect(toggle).toBeEnabled());
      await waitFor(() => expect(toggle).toHaveProperty("checked", enabled));
      await expectServerBetaPreference(enabled);
      window.dispatchEvent(new Event("focus"));
      await waitFor(() => expect(toggle).toHaveProperty("checked", enabled));
      const tools = canvas.queryByRole("button", { name: "Paint Tools Beta" });
      if (enabled) await expect(tools).toBeVisible();
      else await expect(tools).not.toBeInTheDocument();
    }
    // Re-entering Settings reads the same account preference rather than resetting it.
    await userEvent.click(canvas.getByRole("button", { name: "Paint Tools Beta" }));
    const title = await canvas.findByRole("heading", { name: "Paint Tools Beta" });
    await expect(within(title).getByText("Beta")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /Data & settings/ }));
    await expect(await canvas.findByRole("switch", { name: "Beta features" })).toBeChecked();
  },
};

export const BetaOnBadges: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("heading", { level: 2, name: /Workbench/ });
    const panel = await navigation(canvas);
    const tools = await panel.findByRole("button", { name: "Paint Tools Beta" });
    await expect(within(tools).getByText("Beta")).toBeVisible();
    await userEvent.click(tools);
    const title = await canvas.findByRole("heading", { name: "Paint Tools Beta" });
    await expect(within(title).getByText("Beta")).toBeVisible();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
  parameters: { ...betaViewports, betaFeatures: true },
  globals: desktopViewport,
  beforeEach: startAt(""),
};
export const BetaOnBadgesMobile: Story = { ...BetaOnBadges, globals: phoneViewport };

const scanPhoto = new URL("../../../../apps/paintwarden-web/public/icon-512.png", import.meta.url).href;
const photoVault = {
  ...vault,
  miniatures: vault.miniatures.map((mini) =>
    mini.id === miniatures.knight.id ? { ...mini, imageUrl: scanPhoto } : mini,
  ),
};

export const BetaDisableHidesScan: Story = {
  parameters: { ...betaViewports, betaFeatures: true },
  globals: desktopViewport,
  decorators: [mockApi({}, { data: () => photoVault })],
  beforeEach: startAt(""),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("heading", { level: 2, name: /Workbench/ });
    const panel = await navigation(canvas);
    await userEvent.click(panel.getByRole("button", { name: /^Miniatures/ }));
    const openProject = async () => {
      await userEvent.click(
        await canvas.findByRole("button", {
          name: new RegExp(`^(?!Actions for).*${miniatures.knight.title}`),
        }),
      );
      const dialog = within(
        await within(document.body).findByRole("dialog", { name: miniatures.knight.title }),
      );
      await userEvent.click(await dialog.findByRole("button", { name: "Edit recipe" }));
      return dialog;
    };
    const before = await openProject();
    const scan = await before.findByRole("button", { name: /Swatch Scan.*Beta/ });
    await expect(scan).toBeEnabled();
    await expect(within(scan).getByText("Beta")).toBeVisible();
    await userEvent.click(before.getByRole("button", { name: "Close project" }));
    await waitFor(() =>
      expect(
        within(document.body).queryByRole("dialog", { name: miniatures.knight.title }),
      ).not.toBeInTheDocument(),
    );
    await userEvent.click(canvas.getByRole("button", { name: /Data & settings/ }));
    const toggle = await canvas.findByRole("switch", { name: "Beta features" });
    await expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    await expectServerBetaPreference(false);
    await expect(canvas.queryByRole("button", { name: /Paint Tools/ })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: /^Miniatures/ }));
    const after = await openProject();
    await expect(after.queryByRole("button", { name: /Swatch Scan/ })).not.toBeInTheDocument();
    await userEvent.click(after.getByRole("button", { name: "Done" }));
    await expect(after.queryByRole("button", { name: /Swatch Scan/ })).not.toBeInTheDocument();
    await expect(after.getByRole("heading", { name: "Paint recipe" })).toBeVisible();
  },
};

const betaSettings = (enabled: boolean): Story => ({
  parameters: { ...betaViewports, betaFeatures: enabled },
  globals: desktopViewport,
  beforeEach: startAt("#settings"),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("heading", { level: 2, name: /Data & settings/ });
    const toggle = await canvas.findByRole("switch", { name: "Beta features" });
    await expect(toggle).toBeEnabled();
    await expect(toggle).toHaveProperty("checked", enabled);
    await expect(canvas.getByText("Try features that are still in development")).toBeVisible();
    await expectServerBetaPreference(enabled);
    const experimental = canvas.getByRole("heading", { name: "Experimental" });
    await expect(experimental).toBeVisible();
    await expect(canvas.queryByRole("heading", { name: "Beta features" })).not.toBeInTheDocument();
    toggle.closest("section")?.scrollIntoView({ block: "center" });
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
});
export const BetaSettingsOff = betaSettings(false);
export const BetaSettingsOn = betaSettings(true);
export const BetaSettingsOffMobile: Story = { ...betaSettings(false), globals: phoneViewport };
export const BetaSettingsOnMobile: Story = { ...betaSettings(true), globals: phoneViewport };
