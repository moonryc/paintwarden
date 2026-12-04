import { Box, Button } from "@mui/material";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Modal } from "./Modal";

export function TextShareFallback({
  text,
  kind,
  onClose,
}: {
  text: string;
  kind: "shopping-list" | "address" | "command";
  onClose: () => void;
}) {
  const { t } = useTranslation("components");
  const content = useRef<HTMLPreElement>(null);
  const [selected, setSelected] = useState(false);
  const short = kind !== "shopping-list";
  const title = t(
    kind === "address"
      ? "textShareAddressTitle"
      : kind === "command"
        ? "textShareCommandTitle"
        : "textShareShoppingListTitle",
  );
  function selectText() {
    if (!content.current) return;
    const range = document.createRange();
    range.selectNodeContents(content.current);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    setSelected(Boolean(selection));
  }
  return (
    <Modal
      title={title}
      subtitle={t(
        kind === "address"
          ? "textShareAddressInstructions"
          : kind === "command"
            ? "textShareCommandInstructions"
            : "textShareFallbackInstructions",
      )}
      onClose={onClose}
      compactOnPhone={short}
      footer={
        <>
          <Button
            variant="outlined"
            onClick={selectText}
            disableRipple
            sx={{ "&.Mui-focusVisible": { outline: "2px solid var(--ink-faint)", outlineOffset: 2 } }}
          >
            {t("textShareSelectText")}
          </Button>
          {!short && (
            <Button
              component="a"
              variant="contained"
              href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`}
              download="wishlist.txt"
              sx={{ whiteSpace: "normal" }}
            >
              {t("textShareDownload")}
            </Button>
          )}
          {selected && (
            <Box role="status" sx={{ width: "100%", fontSize: "0.8125rem", color: "var(--ink-faint)" }}>
              {t("textShareSelectedHint")}
            </Box>
          )}
        </>
      }
    >
      <Box
        component="pre"
        ref={content}
        tabIndex={0}
        role="region"
        aria-label={title}
        sx={{
          m: 0,
          p: 2,
          border: "1px solid var(--line)",
          borderRadius: 1,
          bgcolor: "var(--sunken)",
          color: "var(--ink)",
          fontFamily: short ? "monospace" : "inherit",
          fontSize: "0.875rem",
          lineHeight: 1.6,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          userSelect: "text",
          minWidth: 0,
        }}
      >
        {text}
      </Box>
    </Modal>
  );
}
