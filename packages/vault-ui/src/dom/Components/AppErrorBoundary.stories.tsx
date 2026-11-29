import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { desktopBridge } from "../storybook/decorators";
import { waitForDialogEntered } from "../storybook/dialog";
import { expectNoPageOverflow } from "../storybook/layout";
import type { CrashReport } from "../utils/crash-reporting";

import { AppErrorBoundary, CrashScreen } from "./AppErrorBoundary";

const meta = {
  title: "Components/CrashScreen",
  component: CrashScreen,
  parameters: { fullBleed: true },
  args: { error: new Error("Cannot read properties of undefined (reading 'name')") },
} satisfies Meta<typeof CrashScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

const detailedError = new Error("This screen could not render");
detailedError.stack = `Error: This screen could not render
    at renderProject (https://paintwarden.invalid/assets/app.js:123:45)
    at renderApplication (https://paintwarden.invalid/assets/app.js:456:78)`;

export const Default: Story = {
  args: { error: detailedError },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const details = canvas.getByText("Details", { selector: "summary" });
    const stack = canvas.getByText(/at renderProject/);
    await expect(stack).not.toBeVisible();
    await userEvent.click(details);
    await expect(stack).toBeVisible();
    await expect(stack).toHaveTextContent("app.js:123:45");
    await expect(details.parentElement).toHaveAttribute("open");
    await userEvent.click(details);
    await waitFor(() => expect(details.parentElement).not.toHaveAttribute("open"));
    await expect(stack).not.toBeVisible();
    await expectNoPageOverflow(canvasElement.ownerDocument);
  },
};

export const LongStack: Story = {
  args: {
    error: Object.assign(new Error("A".repeat(400)), {
      stack: `Error: ${"A".repeat(400)}\n    at ${"LongComponentName".repeat(40)} (https://paintwarden.invalid/assets/app.js:123:45)`,
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByText("Details", { selector: "summary" }));
    await expect(canvas.getByText(/at LongComponentName/)).toBeVisible();
    await expectNoPageOverflow(canvasElement.ownerDocument);
  },
};

let crashStorySequence = 0;
function Broken(): never {
  const error = new Error("This component failed to render");
  // Keep story replays independent of the reporter's intentional one-minute dedupe.
  error.stack += `\n    at storyFixture (https://paintwarden.invalid/story.js:${++crashStorySequence}:1)`;
  throw error;
}

const crashPosts = fn<(report: CrashReport) => void>();

// A child that throws is replaced by the crash screen instead of blanking the app.
export const CatchesRenderErrors: Story = {
  beforeEach: () => {
    crashPosts.mockClear();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (input === "/api/diagnostics/crash") {
        if (typeof init?.body === "string") crashPosts(JSON.parse(init.body) as CrashReport);
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return originalFetch(input, init);
    };
    return () => {
      globalThis.fetch = originalFetch;
    };
  },
  render: () => (
    <AppErrorBoundary>
      <Broken />
    </AppErrorBoundary>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
    await expect(canvas.getByText("This component failed to render")).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    await waitFor(() => expect(crashPosts).toHaveBeenCalledOnce());
    await expect(crashPosts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "react",
        message: "This component failed to render",
        stack: expect.stringContaining("Broken"),
        componentStack: expect.stringContaining("Broken"),
      }),
    );
  },
};

const report = fn(async () => true);
export const SupportExcludesRenderingError: Story = {
  args: { error: new Error("private-render-context /Users/example/vault.sqlite") },
  decorators: [
    desktopBridge(
      { status: "disabled", currentVersion: "1.0.0", version: null, progress: null, error: null },
      { openBugReport: report },
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const reportRow = canvas.getByRole("button", { name: /^Report a bug\b/ });
    await userEvent.click(reportRow);
    const reportElement = await within(document.body).findByRole("dialog", { name: "Report a bug" });
    await waitForDialogEntered(reportElement);
    const reportDialog = within(reportElement);
    await expect(report).not.toHaveBeenCalled();
    await expect(reportDialog.queryByText(/private-render-context|vault.sqlite/)).not.toBeInTheDocument();
    await userEvent.click(reportDialog.getByRole("button", { name: "Report a bug" }));
    await expect(report).toHaveBeenCalledWith("en");
    await userEvent.click(reportDialog.getByRole("button", { name: "Save support bundle" }));
    const preview = await within(document.body).findByRole("dialog", { name: "Review support bundle" });
    await waitForDialogEntered(preview);
    const dialog = within(preview);
    await expect(await dialog.findByText(/"version": "1.0.0"/)).toBeVisible();
    await expect(dialog.queryByText(/private-render-context/)).not.toBeInTheDocument();
    await expect(dialog.queryByText(/vault.sqlite/)).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(preview).not.toBeInTheDocument());
    await expect(reportDialog.getByRole("button", { name: "Save support bundle" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(reportElement).not.toBeInTheDocument());
    await expect(reportRow).toHaveFocus();
  },
};
