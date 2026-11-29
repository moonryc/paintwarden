import { colors } from "@paintwarden/ui/theme-tokens";
import { useEffect, useLayoutEffect, useState, type CSSProperties } from "react";

const chrome = window.paintwardenDesktop?.titleBar;
// macOS hiddenInset leaves comfortable clearance around the native traffic lights.
const height = chrome ? (chrome.platform === "darwin" ? "40px" : "28px") : "0px";
// Set before the first React frame; neither the connection chooser nor lazy pages
// can briefly render underneath the native window buttons.
document.documentElement.style.setProperty("--desktop-titlebar-height", height);

export function DesktopTitleBar() {
  const [state, setState] = useState({ focused: false, fullScreen: false });
  useEffect(() => {
    if (!chrome) return;
    let current = true;
    let eventReceived = false;
    const off = chrome.onState((value) => {
      eventReceived = true;
      setState(value);
    });
    void chrome
      .getState()
      .then((value) => {
        if (current && !eventReceived) setState(value);
      })
      .catch(() => undefined);
    return () => {
      current = false;
      off();
    };
  }, []);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      "--desktop-titlebar-height",
      state.fullScreen ? "0px" : height,
    );
  }, [state.fullScreen]);
  if (!chrome || state.fullScreen) return null;
  return (
    <div
      data-desktop-titlebar=""
      aria-hidden="true"
      onDoubleClick={() => void chrome.doubleClick()}
      style={
        {
          position: "fixed",
          inset: "0 0 auto",
          height,
          zIndex: 2000,
          background: colors.canvas,
          userSelect: "none",
          WebkitAppRegion: "drag",
        } as CSSProperties
      }
    >
      <div
        style={{
          position: "absolute",
          inset: "0 auto 0 0",
          // The sidebar publishes its measured border-box width; absent/hidden
          // sidebars leave the entire chrome canvas-colored (including setup).
          width: "var(--desktop-sidebar-width, 0px)",
          background: colors.surface,
          // An inset shadow paints the divider without adding width at 0px.
          boxShadow: `inset -1px 0 0 ${colors.line}`,
          pointerEvents: "none",
        }}
      />
    </div>
  );
}
