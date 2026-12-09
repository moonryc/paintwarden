import { themeVars } from "../theme-tokens";

const NO_OVERSCROLL_STYLE_ID = "paintwarden-no-overscroll";
const NO_OVERSCROLL_SURFACES = [
  ".MuiPopover-paper",
  ".MuiMenu-paper",
  ".MuiAutocomplete-listbox",
  ".MuiAutocomplete-paper",
  ".MuiDialog-paper",
  ".MuiDialog-container",
  ".MuiDialogContent-root",
  ".MuiDrawer-paper",
  ".MuiTableContainer-root",
];

// Puts the palette variables and the page's base typography on the document, as the web app,
// the desktop app and Storybook all expect.
export function installBaseStyles() {
  for (const [name, value] of Object.entries(themeVars)) {
    document.documentElement.style.setProperty(name, value);
  }
  Object.assign(document.documentElement.style, {
    colorScheme: "dark",
    // No rubber-band or overscroll bounce on the page in either direction.
    overscrollBehavior: "none",
    scrollbarGutter: "stable",
    overflowWrap: "anywhere",
    lineHeight: "1.5",
    minHeight: "100%",
    width: "100%",
  });
  Object.assign(document.body.style, {
    background: "var(--canvas)",
    color: "var(--ink)",
    fontFamily: "var(--font-sans)",
    fontFeatureSettings: '"cv11", "ss01"',
    margin: "0",
    minHeight: "100%",
    overscrollBehavior: "none",
    WebkitTapHighlightColor: "transparent",
    WebkitTextSizeAdjust: "100%",
    width: "100%",
  });
  // No overscroll bounce, glow or scroll chaining in MUI's scrolling surfaces (menus, popovers,
  // autocomplete lists, dialogs, drawers, tables); app scroll areas set it in their own sx.
  // Never apply it to every element: Chromium then lets an overflow:hidden element (a clipped
  // card or option) capture the mouse wheel, so the page or list under the cursor stops scrolling.
  if (!document.getElementById(NO_OVERSCROLL_STYLE_ID)) {
    const style = document.createElement("style");
    style.id = NO_OVERSCROLL_STYLE_ID;
    style.textContent = `${NO_OVERSCROLL_SURFACES.join(", ")} { overscroll-behavior: none; }`;
    document.head.append(style);
  }
  const root = document.getElementById("root");
  if (root)
    Object.assign(root.style, {
      minHeight: "calc(100dvh - var(--desktop-titlebar-height, 0px))",
      width: "100%",
    });
}
