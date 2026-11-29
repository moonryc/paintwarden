import Box from "@mui/material/Box";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";

import { paints } from "../storybook/fixtures";

import { PaintPickerOption } from "./PaintPickerOption";

const meta = {
  title: "Components/PaintPickerOption",
  component: PaintPickerOption,
  args: { paint: paints.crimson, optionProps: { role: "option", "aria-selected": false } },
  decorators: [
    (Story) => (
      <Box component="ul" role="listbox" aria-label="Paints" sx={{ width: 280, m: 0, p: 0 }}>
        <Story />
      </Box>
    ),
  ],
} satisfies Meta<typeof PaintPickerOption>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ColoredPaint: Story = {
  play: async ({ canvasElement }) => {
    const row = within(canvasElement).getByRole("option");
    await expect(row.querySelector("b")).toHaveTextContent("Crimson Base");
    await expect(row.querySelector("small")).toHaveTextContent("Example Paints · Base");
    await expect(row.querySelector('[style*="background-color"]')).toHaveStyle({
      backgroundColor: "#9a1115",
    });
  },
};

export const UnknownColor: Story = {
  args: { paint: paints.unknown },
  play: async ({ canvasElement }) => {
    const row = within(canvasElement).getByRole("option");
    await expect(row).toHaveAccessibleName("Mystery Medium Example Paints · Technical");
    await expect(row.querySelector('[style*="background-color"]')).toHaveStyle({ backgroundColor: "#aaa" });
  },
};

export const LongLabels: Story = {
  args: {
    paint: {
      ...paints.skyBlue,
      name: "A very long and descriptive blue paint name that must not widen the picker",
      brand: "An exceptionally long paint manufacturer",
      range: "An exceptionally long paint range",
    },
    optionProps: {
      role: "option",
      "aria-selected": false,
      id: "highlighted-paint-option",
      className: "MuiAutocomplete-option Mui-focused",
      "aria-disabled": false,
    },
  },
  play: async ({ canvasElement }) => {
    const row = within(canvasElement).getByRole("option");
    await expect(row).toHaveAttribute("id", "highlighted-paint-option");
    await expect(row).toHaveClass("Mui-focused");
    await expect(row).toHaveAttribute("aria-selected", "false");
    for (const label of row.querySelectorAll("b, small")) {
      await expect(label).toHaveStyle({ textOverflow: "ellipsis", whiteSpace: "nowrap" });
      await expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(
        row.getBoundingClientRect().right,
      );
    }
  },
};
