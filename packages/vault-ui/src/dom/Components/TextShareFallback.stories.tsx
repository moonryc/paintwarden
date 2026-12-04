import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { TextShareFallback } from "./TextShareFallback";

const text = "Shopping list\n\nCitadel\n• Abaddon Black × 1\n• Retributor Armour × 2";
const meta = {
  title: "Components/TextShareFallback",
  component: TextShareFallback,
  args: { text, kind: "shopping-list", onClose: fn() },
} satisfies Meta<typeof TextShareFallback>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CopyOrDownload: Story = {
  play: async () => {
    const dialog = await within(document.body).findByRole("dialog", { name: "Share shopping list" });
    const controls = within(dialog);
    await waitFor(() =>
      expect(controls.getByText(/Your browser can’t copy this automatically here/)).toBeVisible(),
    );
    // Opening a fallback must not select text or focus a text input.
    await expect(document.activeElement?.tagName).not.toMatch(/^(TEXTAREA|INPUT)$/);
    await userEvent.click(controls.getByRole("button", { name: "Select text" }));
    await expect(window.getSelection()?.toString()).toBe(text);
    await expect(controls.getByRole("status")).toHaveTextContent(
      "Selected. Press ⌘C / Ctrl+C, or long-press and choose Copy on a phone.",
    );
    const download = controls.getByRole("link", { name: "Download list" });
    await expect(download).toHaveAttribute("download", "wishlist.txt");
    await expect(decodeURIComponent(download.getAttribute("href")!.split(",")[1])).toBe(text);
    await expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const LongText: Story = {
  args: { text: `${"LongUnbrokenPaintName".repeat(30)}\n`.repeat(100) },
  play: async () => {
    const dialog = await within(document.body).findByRole("dialog");
    await expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
    await waitFor(() => expect(within(dialog).getByRole("link", { name: "Download list" })).toBeVisible());
  },
};

export const ShoppingList: Story = {};

export const Address: Story = {
  args: { text: "http://192.168.1.10:3180", kind: "address" },
  play: async () => {
    const dialog = await within(document.body).findByRole("dialog", { name: "Copy address" });
    await waitFor(() => expect(within(dialog).getByText("Select the address and copy it.")).toBeVisible());
    await expect(within(dialog).queryByRole("link")).toBeNull();
    await expect(dialog.getBoundingClientRect().height).toBeLessThan(420);
  },
};

export const Command: Story = {
  args: { text: "tailscale serve http://127.0.0.1:3180", kind: "command" },
  play: async () => {
    const dialog = await within(document.body).findByRole("dialog", { name: "Copy command" });
    await waitFor(() => expect(within(dialog).getByText("Select the command and copy it.")).toBeVisible());
    await expect(within(dialog).queryByRole("link")).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Select text" }));
    await expect(window.getSelection()?.toString()).toBe("tailscale serve http://127.0.0.1:3180");
    await expect(within(dialog).getByRole("status")).toBeVisible();
  },
};
