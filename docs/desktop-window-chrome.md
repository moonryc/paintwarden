# Desktop window chrome

The desktop title area continues the two app columns all the way to the top of
the window: **surface** over the visible sidebar, **canvas** over the content.
Its vertical divider aligns with the sidebar border; neither column has a
separate horizontal title-strip seam, border or shadow. There is no visible
centered Paintwarden label on any platform. The native `BrowserWindow.title`
metadata remains Paintwarden for the operating system and accessibility.

`VaultLayout` fixes the sidebar at `top: 0` and pads its navigation by
`--desktop-titlebar-height`. A layout effect measures the actual sidebar border
box and publishes `--desktop-sidebar-width` on the document element. A
`ResizeObserver` updates it when the responsive sidebar changes size or becomes
`display: none` (width zero). Unmount disconnects the observer and removes the
property, so connection/setup screens do not inherit an old sidebar width. The
desktop title area uses that measurement, not a duplicate width or breakpoint,
to paint the sidebar surface and its final 1px divider. A hidden/absent sidebar
leaves the whole title area canvas-colored. In browsers the titlebar height is
zero and no desktop title area is rendered; navigation geometry is unchanged.

The shared `theme-shell.json` canvas token still supplies the native window's
opaque first frame. The app currently has only a dark theme: OS light/dark
appearance does not select a nonexistent app theme. Windows/Linux overlays
explicitly use the canvas and contrasting secondary text color rather than an
unrelated OS background. Native controls stay unobscured: no HTML buttons or
visible title text are placed beneath them.

On macOS, `titleBarStyle: hiddenInset` keeps native traffic lights over the
transparent native title area at `{x:12,y:12}`. With the desktop sidebar visible,
the renderer paints its surface beneath those controls; without a sidebar it
paints canvas. The window itself is not transparent and no vibrancy/native addon
is needed. Its 40px drag area leaves room around the buttons. Windows/Linux use
`titleBarStyle: hidden` with matching `titleBarOverlay` colors and a 28px height.

Space for native controls is reserved before the first React frame, including
the connection chooser and owner setup. The sidebar's navigation, sticky header,
full-height screens and modal roots honor the same platform-specific inset.
Fullscreen hides the title area and removes its inset. The full title area is
draggable; its decorative sidebar continuation ignores pointer events.
Electron's native drag region retains window drag and title-bar gestures. The
double-click IPC handler also honors `AppleActionOnDoubleClick` (None, Minimize,
or maximize/restore). Focus updates still arrive from the native window, but no
renderer title text is drawn or dimmed.

The desktop document still scrolls through the normal window scroller, preserving
sticky toolbars and scroll restoration. Its custom scrollbar track reserves the
same native-control inset at the top, so neither track nor thumb begins over the
draggable region. Body padding reserves content space; no second nested document
scroller is introduced. Browser scrollbars are unchanged.

## Checks

`node --test apps/paintwarden-electron/desktop-window.test.cjs` checks platform
styles, native control positions, matching native canvas/overlay colors, control
contrast, and macOS double-click preferences without building the app.

The native flow uses `[data-desktop-titlebar]` rather than visible title text.
`npm run e2e:native` checks the packaged app with an isolated profile,
`PAINTWARDEN_E2E=1` and `--hidden`. Acceptance must cover sidebar surface and
content canvas pixels across the top boundary, aligned vertical divider,
responsive sidebar width/absence, no title label, native button position,
drag region, content clearance, fullscreen wiring and overflow.

`capturePage` includes the renderer title area, **not** native traffic-light
pixels. It does not certify real pointer drag, OS double-click gestures or
fullscreen Space transitions: those require a visible manual acceptance pass.
Tests never make the window visible to perform them. The flow explicitly sets
`nativeTheme.themeSource` to `light` and `dark` and saves 1440px/390px renderer
captures as `titlebar-native-{light,dark}-{width}.png`, checking paired surface
and canvas pixels above/below the former seam, sidebar width/top/padding, scrollbar
clearance, hidden visible title/native title metadata, and that the window remains
hidden. It restores the original native theme
and size even if an assertion fails. These are **native appearance variants**,
not a light app theme or a change to the user's system settings. Check
Windows/Linux native control glyphs visually in both OS appearances as well.

For the optional 13-locale desktop/phone acceptance matrix and screenshots:

```sh
node e2e/native-smoke.mjs --ui-quick3 --artifacts outputs/ui-quick3
```

## First-party API references

- [Electron custom title bars](https://www.electronjs.org/docs/latest/tutorial/custom-title-bar):
  `hiddenInset`, native traffic-light positioning, and Windows/Linux overlay
  background/symbol color options.
- [Electron custom window interactions](https://www.electronjs.org/docs/latest/tutorial/custom-window-interactions):
  draggable regions ignore pointer events; interactive controls must be excluded
  with `app-region: no-drag` if any are added in future.
