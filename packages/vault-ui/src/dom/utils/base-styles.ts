import { themeVars } from "../theme-tokens";

const NO_OVERSCROLL_STYLE_ID = "paintwarden-no-overscroll";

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
  // No overscroll bounce, glow or scroll chaining anywhere in the app: every scroll container,
  // including MUI menus, popovers, drawers and lists, stops at its edge in both directions.
  if (!document.getElementById(NO_OVERSCROLL_STYLE_ID)) {
    const style = document.createElement("style");
    style.id = NO_OVERSCROLL_STYLE_ID;
    style.textContent = "*, *::before, *::after { overscroll-behavior: none; }";
    document.head.append(style);
  }
  const root = document.getElementById("root");
  if (root)
    Object.assign(root.style, {
      minHeight: "calc(100dvh - var(--desktop-titlebar-height, 0px))",
      width: "100%",
    });
}
