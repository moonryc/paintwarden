import Box from "@mui/material/Box";
import type { HTMLAttributes } from "react";

import { truncateSx } from "../utils/truncate";

import { PaintBottle } from "./PaintBottle";

export type PaintOption = {
  id: string;
  brand: string;
  range: string;
  name: string;
  colorHex: string | null;
};

/** Keep the listbox semantics and handlers supplied by the autocomplete. */
export function PaintPickerOption({
  paint,
  optionProps,
}: {
  paint: PaintOption;
  optionProps: HTMLAttributes<HTMLLIElement>;
}) {
  return (
    <Box
      component="li"
      {...optionProps}
      sx={{ boxSizing: "border-box", display: "flex", alignItems: "center", gap: "0.75rem" }}
    >
      <PaintBottle paint={paint} size="sm" />
      <Box
        component="span"
        sx={{
          minWidth: 0,
          flex: "1",
        }}
      >
        <Box
          component="b"
          sx={{
            display: "block",
            ...truncateSx,
            fontSize: "0.875rem",
            lineHeight: 10 / 7,
          }}
        >
          {paint.name}
        </Box>
        <Box
          component="small"
          sx={{
            display: "block",
            ...truncateSx,
            color: "var(--ink-faint)",
          }}
        >
          {paint.brand} · {paint.range}
        </Box>
      </Box>
    </Box>
  );
}
