import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { desktopBridge } from "../storybook/decorators";
import { waitForDialogEntered } from "../storybook/dialog";

import { ReportBugButton } from "./ReportBugButton";

const meta = {
  title: "Components/ReportBugButton",
  component: ReportBugButton,
  args: { report: fn(async () => undefined) },
} satisfies Meta<typeof ReportBugButton>;
export default meta;
type Story = StoryObj<typeof meta>;

async function openReport(canvasElement: HTMLElement) {
  await userEvent.click(within(canvasElement).getByRole("button", { name: "Report a bug" }));
  const dialog = await within(document.body).findByRole("dialog", { name: "Report a bug" });
  await waitForDialogEntered(dialog);
  return within(dialog);
}

export const Default: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await openReport(canvasElement);
    // Opening the modal must not launch the browser or create a report.
    await expect(args.report).not.toHaveBeenCalled();
    await expect(
      dialog.getByText(
        "Opens the Paintwarden bug-reporting guide in your browser. Nothing is attached automatically.",
      ),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save support bundle" })).toBeVisible();
    await expect(dialog.queryByRole("button", { name: "Open logs folder" })).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Report a bug" }));
    await expect(args.report).toHaveBeenCalledWith("en");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("dialog")).not.toBeInTheDocument());
    await expect(within(canvasElement).getByRole("button", { name: "Report a bug" })).toHaveFocus();
  },
};

export const CancelWithoutReporting: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await openReport(canvasElement);
    await userEvent.click(dialog.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(within(document.body).queryByRole("dialog")).not.toBeInTheDocument());
    await expect(args.report).not.toHaveBeenCalled();
    await expect(within(canvasElement).getByRole("button", { name: "Report a bug" })).toHaveFocus();
  },
};

export const Failure: Story = {
  args: {
    report: fn(async () => {
      throw new Error("Private internal failure must not be displayed");
    }),
  },
  play: async ({ canvasElement, args }) => {
    const dialog = await openReport(canvasElement);
    await expect(args.report).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Report a bug" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent(
      "Could not complete this support action. Please try again.",
    );
    await expect(dialog.queryByText(/Private internal failure/)).not.toBeInTheDocument();
    await expect(within(canvasElement).queryByRole("alert")).not.toBeInTheDocument();
    await expect(dialog.getByRole("button", { name: "Report a bug" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("dialog")).not.toBeInTheDocument());
  },
};

export const Retry: Story = {
  args: {
    report: fn(async () => undefined),
  },
  play: async ({ canvasElement, args }) => {
    args.report!.mockRejectedValueOnce(new Error("Private failure"));
    const dialog = await openReport(canvasElement);
    await userEvent.click(dialog.getByRole("button", { name: "Report a bug" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent(
      "Could not complete this support action.",
    );
    await userEvent.click(dialog.getByRole("button", { name: "Report a bug" }));
    await expect(args.report).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(dialog.queryByRole("alert")).not.toBeInTheDocument());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("dialog")).not.toBeInTheDocument());
  },
};

export const NoInlineHint: Story = {
  args: { showHint: false },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).queryByText(/Opens the Paintwarden bug-reporting guide/),
    ).not.toBeInTheDocument();
    const dialog = await openReport(canvasElement);
    await expect(dialog.getByText(/Opens the Paintwarden bug-reporting guide/)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("dialog")).not.toBeInTheDocument());
  },
};

const openLogsFolder = fn(async () => "");
export const DesktopLogs: Story = {
  decorators: [
    desktopBridge(
      { status: "disabled", currentVersion: "1.0.0", version: null, progress: null, error: null },
      { openLogsFolder },
    ),
  ],
  play: async ({ canvasElement, args }) => {
    openLogsFolder.mockResolvedValueOnce("PRIVATE path could not be opened");
    openLogsFolder.mockRejectedValueOnce(new Error("PRIVATE failure"));
    const dialog = await openReport(canvasElement);
    await expect(dialog.getByRole("button", { name: "Save support bundle" })).toBeVisible();
    const openLogs = dialog.getByRole("button", { name: "Open logs folder" });
    await expect(openLogsFolder).not.toHaveBeenCalled();
    for (let attempt = 0; attempt < 2; attempt++) {
      await userEvent.click(openLogs);
      await expect(await dialog.findByRole("alert")).toHaveTextContent(
        "Could not complete this support action. Please try again.",
      );
      await expect(openLogs).toBeEnabled();
      await expect(dialog.queryByText(/PRIVATE/)).not.toBeInTheDocument();
    }
    await userEvent.click(openLogs);
    await expect(openLogsFolder).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(dialog.queryByRole("alert")).not.toBeInTheDocument());
    await expect(args.report).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("dialog")).not.toBeInTheDocument());
  },
};
