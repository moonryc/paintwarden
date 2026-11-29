import Vault from "@paintwarden/ui";
import { installGlobalCrashHandlers } from "@paintwarden/ui/crash-reporting";
import { LanguageProvider } from "@paintwarden/ui/i18n";
import { createRoot } from "react-dom/client";

import inter400 from "@fontsource/inter/files/inter-latin-400-normal.woff2?url";
import inter600 from "@fontsource/inter/files/inter-latin-600-normal.woff2?url";
import inter700 from "@fontsource/inter/files/inter-latin-700-normal.woff2?url";
import fraunces from "@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2?url";

import DesktopConnection from "./desktop-connection";
import { DesktopTitleBar } from "./desktop-titlebar";

installGlobalCrashHandlers();

for (const [family, source, weight] of [
  ["Inter", inter400, "400"],
  ["Inter", inter600, "600"],
  ["Inter", inter700, "700"],
  ["Fraunces", fraunces, "100 900"],
] as const) {
  void new FontFace(family, `url(${source})`, { weight })
    .load()
    .then((face) => document.fonts.add(face))
    .catch(() => undefined);
}

if (window.paintwardenDesktop?.titleBar) {
  const chromeStyles = document.createElement("style");
  chromeStyles.textContent = `
  body { padding-top: var(--desktop-titlebar-height, 0px) !important; }
  /* Keep normal document/window scrolling (sticky toolbars and restoration use it),
     but never draw its thumb or track over the native draggable region. */
  html::-webkit-scrollbar { width: 12px; height: 12px; }
  html::-webkit-scrollbar-track {
    background: var(--canvas, #202020);
    margin-top: var(--desktop-titlebar-height, 0px);
  }
  html::-webkit-scrollbar-thumb {
    background: var(--line-strong, #4a4a4a);
    border: 3px solid var(--canvas, #202020);
    border-radius: 12px;
  }
  html::-webkit-scrollbar-corner { background: var(--canvas, #202020); }
  /* Menus/popovers calculate viewport coordinates: never inset their modal root.
     Only blocking dialog/drawer surfaces need clearance beneath native chrome. */
  .MuiDialog-root { top: var(--desktop-titlebar-height, 0px) !important; }
  .MuiDialog-paperFullScreen { height: 100% !important; max-height: 100% !important; }
  .MuiDrawer-paper {
    top: var(--desktop-titlebar-height, 0px) !important;
    height: calc(100% - var(--desktop-titlebar-height, 0px)) !important;
  }
`;
  document.head.append(chromeStyles);
}

const webPage = ["http:", "https:"].includes(location.protocol) && !window.paintwardenDesktop;

if (webPage && import.meta.env.DEV && "serviceWorker" in navigator) {
  Promise.all([
    navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => Promise.all(registrations.map((registration) => registration.unregister()))),
    "caches" in window
      ? caches
          .keys()
          .then((keys) =>
            Promise.all(
              keys.filter((key) => key.startsWith("paintwarden-shell")).map((key) => caches.delete(key)),
            ),
          )
      : Promise.resolve(),
  ])
    .then(() => {
      if (navigator.serviceWorker.controller && !sessionStorage.getItem("paintwarden-dev-cache-reset")) {
        sessionStorage.setItem("paintwarden-dev-cache-reset", "1");
        location.reload();
      }
    })
    .catch(() => undefined);
} else if (webPage && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
}

createRoot(document.getElementById("root")!).render(
  <LanguageProvider>
    <DesktopTitleBar />
    {window.paintwardenDesktop ? <DesktopConnection bridge={window.paintwardenDesktop} /> : <Vault />}
  </LanguageProvider>,
);
