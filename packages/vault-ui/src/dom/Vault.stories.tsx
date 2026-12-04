import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { miniatures, paints, vault } from "./storybook/fixtures";
import { mockApi } from "./storybook/mock-api";
import Vault from "./Vault";

// The whole app against a stand-in server with the sample vault, so pages and dialogs get the
// same accessibility checks as the components they use.
const meta = {
  title: "App/Vault",
  render: () => <Vault />,
  decorators: [mockApi()],
  parameters: { fullBleed: true },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

type Canvas = ReturnType<typeof within>;

// On narrow screens the navigation sits in a drawer behind the menu button.
async function openPage(canvas: Canvas, name: string) {
  await canvas.findByRole("heading", { level: 2, name: /Workbench/ });
  const menu = canvas.queryByRole("button", { name: "Open navigation" });
  if (menu) await userEvent.click(menu);
  const nav = await within(document.body).findByRole("navigation", { name: "Primary" });
  // The settings button sits below the page list, in the same panel.
  const panel = within(nav.parentElement ?? nav);
  if (name === "Paint Tools") {
    const tools = await panel.findByRole("button", { name: "Paint Tools Beta" });
    await expect(tools.querySelectorAll(".MuiChip-root")).toHaveLength(1);
    await expect(tools.scrollWidth).toBeLessThanOrEqual(tools.clientWidth);
  }
  await userEvent.click(await panel.findByRole("button", { name: new RegExp(name) }));
}

export const Workbench: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("heading", { level: 1, name: /Workbench/ })).toBeInTheDocument();
  },
};

const page = (name: string, heading: RegExp): Story => ({
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openPage(canvas, name);
    await expect(await canvas.findByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
  },
});

export const Miniatures = page("Miniatures", /Miniatures/);
export const Paints = page("Paints", /Paints/);
export const Wishlist = page("Wishlist", /Wishlist/);
export const Schemes = page("Schemes", /Schemes/);
export const Templates = page("Templates", /Templates/);
export const PaintTools: Story = {
  parameters: { betaFeatures: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openPage(canvas, "Paint Tools");
    const title = await canvas.findByRole("heading", { level: 2, name: "Paint Tools Beta" });
    await expect(title.querySelectorAll(".MuiChip-root")).toHaveLength(1);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};
export const Settings = page("Data & settings", /Data & settings/);

export const Plugins: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openPage(canvas, "Data & settings");
    await userEvent.click(await canvas.findByRole("button", { name: "Manage plugins" }));
    await expect(await within(document.body).findByRole("dialog", { name: "Plugins" })).toBeInTheDocument();
  },
};

export const PaintDetails: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openPage(canvas, "Paints");
    await userEvent.click(await canvas.findByRole("button", { name: new RegExp(`^${paints.crimson.name}`) }));
    await expect(await within(document.body).findByRole("dialog")).toBeInTheDocument();
  },
};

export const Project: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openPage(canvas, "Miniatures");
    await userEvent.click(
      await canvas.findByRole("button", { name: new RegExp(`^(?!Actions for).*${miniatures.knight.title}`) }),
    );
    const dialog = await within(document.body).findByRole("dialog", { name: miniatures.knight.title });
    await expect(
      await within(dialog).findByRole("heading", { name: miniatures.knight.title }),
    ).toBeInTheDocument();
    await expect(within(dialog).queryByText("Loading project…")).not.toBeInTheDocument();
  },
};

export const AddMiniature: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openPage(canvas, "Miniatures");
    await userEvent.click(await canvas.findByRole("button", { name: /Add miniature/ }));
    const dialog = within(await within(document.body).findByRole("dialog", { name: /miniature/i }));
    await expect(
      dialog.queryByRole("group", { name: "What would you like to add?" }),
    ).not.toBeInTheDocument();
  },
};

const serverError = () => Response.json({ error: "Server error" }, { status: 500 });

const legacySnapshotRequest = fn(serverError);

// A failed legacy endpoint cannot affect any migrated screen. Auth failure
// remains a separate full-shell retry path below.
export const LegacySnapshotUnavailable: Story = {
  decorators: [mockApi({ "/api/state": legacySnapshotRequest })],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openPage(canvas, "Wishlist");
    await expect(await canvas.findByRole("heading", { level: 1, name: /Wishlist/ })).toBeInTheDocument();
    await expect(legacySnapshotRequest).not.toHaveBeenCalled();
    await expect(canvas.queryByText(/open your vault/)).not.toBeInTheDocument();
  },
};

export const AccessCheckFailure: Story = {
  decorators: [mockApi({ "/api/auth/status": serverError })],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole("heading", { name: /open your vault/ }, { timeout: 5000 }),
    ).toBeInTheDocument();
    await expect(canvas.getByRole("alert")).toHaveTextContent("Could not check vault access");
  },
};

let serverDown = false;

// A failed refresh keeps the loaded vault on screen, says so, and Settings stops saying Connected.
export const RefreshFailure: Story = {
  decorators: [mockApi({ "/api/auth/status": () => (serverDown ? serverError() : undefined) })],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    serverDown = false;
    await openPage(canvas, "Data & settings");
    await expect(await canvas.findByText("Connected")).toBeInTheDocument();
    serverDown = true;
    window.dispatchEvent(new Event("focus"));
    await expect(
      await canvas.findByText(/Could not refresh your vault/, undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    await expect(canvas.getByText("Not connected")).toBeInTheDocument();
    serverDown = false;
  },
};

let changedElsewhere = false;
const renamed = "Renamed on another device";

const changedVault = {
  ...vault,
  miniatures: vault.miniatures.map((mini) =>
    mini.id === miniatures.knight.id ? { ...mini, title: renamed } : mini,
  ),
};

// After a stream ends, focus catch-up invalidates and refetches Apollo projections
// without loading a snapshot. A live stream correctly skips redundant focus queries.
export const ChangesFromAnotherClient: Story = {
  decorators: [
    mockApi(
      {},
      {
        data: () => (changedElsewhere ? changedVault : vault),
        revision: () => (changedElsewhere ? 1 : 0),
        disconnectStream: true,
      },
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    changedElsewhere = false;
    await openPage(canvas, "Miniatures");
    await canvas.findByRole("button", { name: new RegExp(`^(?!Actions for).*${miniatures.knight.title}`) });
    changedElsewhere = true;
    window.dispatchEvent(new Event("focus"));
    await expect(
      await canvas.findByRole("button", { name: new RegExp(`^(?!Actions for).*${renamed}`) }),
    ).toBeInTheDocument();
    changedElsewhere = false;
  },
};

// Access checks use REST, before any page query is allowed. Deep links must not
// flash the workbench while this check or a lazy page import is pending.
export const StartupWorkbench: Story = {
  decorators: [mockApi({ "/api/auth/status": () => new Promise<Response>(() => {}) })],
  beforeEach: () => {
    const hash = window.location.hash;
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    return () =>
      window.history.replaceState(null, "", window.location.pathname + window.location.search + hash);
  },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole("status")).toHaveTextContent("Loading Workbench");
    await expect(canvasElement.querySelectorAll("[data-skeleton]")).toHaveLength(1);
    await expect(canvasElement.querySelector('[data-skeleton="home"]')).toHaveAttribute("aria-busy", "true");
  },
};

export const StartupPaintsDeepLink: Story = {
  decorators: [mockApi({ "/api/auth/status": () => new Promise<Response>(() => {}) })],
  beforeEach: () => {
    const hash = window.location.hash;
    window.history.replaceState(null, "", "#paints");
    return () =>
      window.history.replaceState(null, "", window.location.pathname + window.location.search + hash);
  },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole("status")).toHaveTextContent("Loading Paints");
    await expect(canvasElement.querySelectorAll("[data-skeleton]")).toHaveLength(1);
    await expect(canvasElement.querySelector('[data-skeleton="paints"]')).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await expect(canvasElement.querySelector('[data-skeleton="home"]')).toBeNull();
  },
};

// The server flag alone controls setup-code UI and the setup POST body. A failed
// submission deliberately keeps the form visible so both contracts can be checked.
const ownerSetup = (setupCodeRequired: boolean): Story => ({
  decorators: [
    mockApi({
      "/api/auth/status": () =>
        Response.json({
          setupRequired: true,
          setupCodeRequired,
          username: null,
          requireSignIn: false,
          authenticated: false,
        }),
    }),
  ],
  parameters: {
    viewport: {
      options: {
        phone390: { name: "Phone 390", styles: { width: "390px", height: "844px" } },
        desktop1440: { name: "Desktop 1440", styles: { width: "1440px", height: "1050px" } },
      },
    },
  },
  globals: { viewport: { value: "desktop1440", isRotated: false } },
  play: async ({ canvasElement, globals }) => {
    const main = await within(canvasElement).findByRole("main");
    const form = within(main);
    await expect(
      await form.findByRole("heading", { level: 1, name: "Set up Paintwarden" }),
    ).toBeInTheDocument();
    await expect(form.getByText(/Create the owner account for this server/)).toBeVisible();
    const username = form.getByRole("textbox", { name: "Username" });
    const password = form.getByLabelText(/^Password/);
    await expect(username).toBeRequired();
    await expect(password).toBeRequired();
    await expect(password).toHaveAttribute("autocomplete", "new-password");
    const code = form.queryByRole("textbox", { name: "Setup code" });
    if (setupCodeRequired) {
      await expect(code).toBeVisible();
      await expect(code).toBeRequired();
      await expect(form.getByText(/Printed in the server log/)).toBeVisible();
      await userEvent.type(code!, "story-setup-code");
    } else {
      await expect(code).not.toBeInTheDocument();
      await expect(main).not.toHaveTextContent(/setup code|server log|docker compose/i);
      await expect(main.querySelectorAll("input")).toHaveLength(2);
    }
    await userEvent.type(username, "new-owner");
    await userEvent.type(password, "owner-password-123");
    const submit = fn((_body: unknown) => serverError());
    const fetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
      if (url.pathname === "/api/auth/setup" && init?.method === "POST") {
        return submit(JSON.parse(typeof init.body === "string" ? init.body : ""));
      }
      return fetch(input, init);
    };
    try {
      await userEvent.click(form.getByRole("button", { name: "Create account" }));
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      await expect(submit).toHaveBeenCalledWith({
        username: "new-owner",
        password: "owner-password-123",
        ...(setupCodeRequired ? { setupCode: "story-setup-code" } : {}),
      });
      await expect(await form.findByRole("alert")).toBeVisible();
    } finally {
      window.fetch = fetch;
    }
    const viewport = globals.viewport as { value: string };
    await expect(window.innerWidth).toBe(viewport.value === "phone390" ? 390 : 1440);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
});

export const OwnerSetupLandmark = ownerSetup(false);
export const OwnerSetupWithCode = ownerSetup(true);
export const OwnerSetupMobile: Story = {
  ...ownerSetup(false),
  globals: { viewport: { value: "phone390", isRotated: false } },
};
export const OwnerSetupWithCodeMobile: Story = {
  ...ownerSetup(true),
  globals: { viewport: { value: "phone390", isRotated: false } },
};

export const LoginLandmark: Story = {
  decorators: [
    mockApi({
      "/api/auth/status": () =>
        Response.json({
          setupRequired: false,
          setupCodeRequired: false,
          username: "Sample owner",
          requireSignIn: true,
          authenticated: false,
        }),
    }),
  ],
  play: async ({ canvasElement }) => {
    const main = await within(canvasElement).findByRole("main");
    await expect(
      await within(main).findByRole("heading", { level: 1, name: "Sign in to Paintwarden" }),
    ).toBeInTheDocument();
    await expect(within(main).getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  },
};

// Exercise real provider/outlet wiring via a failed reconciliation, not a
// warning injected by the decorator. Loaded screen queries still succeed.
const unavailableReconciliation = fn((name: string) =>
  name === "VaultInvalidation" ? serverError() : undefined,
);

export const LiveUpdatesDisconnected: Story = {
  decorators: [mockApi({}, { query: unavailableReconciliation, disconnectStream: true })],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const main = await canvas.findByRole("main");
    await canvas.findByRole("heading", { level: 2, name: /Workbench/ });
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(unavailableReconciliation).toHaveBeenCalledWith("VaultInvalidation"));
    const notice = (await within(main).findByText("Connection lost. Reconnecting…")).closest(
      "[data-app-banner]",
    ) as HTMLElement;
    await expect(within(notice).getByRole("button", { name: "Retry" })).toBeVisible();
    await userEvent.click(within(notice).getByRole("button", { name: "Close" }));
    await expect(notice).not.toBeInTheDocument();
    await waitFor(() => expect(canvas.getByRole("heading", { level: 2, name: /Workbench/ })).toBeVisible());
  },
};

let denyReconciliation = false;
const deniedReconciliation = fn((name: string) =>
  name === "VaultInvalidation" && denyReconciliation
    ? Response.json(
        { errors: [{ message: "Private auth diagnostic", extensions: { code: "UNAUTHENTICATED" } }] },
        { status: 401 },
      )
    : undefined,
);
export const AccessDenialUnmountsPrivateWindows: Story = {
  decorators: [mockApi({}, { query: deniedReconciliation, disconnectStream: true })],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    denyReconciliation = false;
    await canvas.findByRole("heading", { level: 2, name: /Workbench/ });
    denyReconciliation = true;
    window.dispatchEvent(new Event("focus"));
    const warning = await canvas.findByRole("alert");
    await expect(warning).toHaveTextContent("Vault access expired. Sign in again.");
    await expect(canvas.queryByRole("navigation", { name: "Primary" })).not.toBeInTheDocument();
    await expect(canvas.queryByRole("heading", { name: /Workbench/ })).not.toBeInTheDocument();
    await expect(canvas.queryByRole("list", { name: "Miniature shelf" })).not.toBeInTheDocument();
    denyReconciliation = false;
    await userEvent.click(within(warning).getByRole("button", { name: "Retry" }));
    await expect(await canvas.findByRole("heading", { level: 2, name: /Workbench/ })).toBeInTheDocument();
  },
};
