# Desktop download requirements

The website's desktop download cards describe the current packaging configuration,
not a guarantee that every eligible OS version has been release-certified. These
cards remain behind `PUBLIC_RELEASES_AVAILABLE=true`; the default private-beta
page still contains no installers, repository links or setup commands.

## Minimum OS and available packages

- **Mac:** macOS **13 Ventura or later**, on **Apple silicon (M1 or newer)**.
  Both the **DMG** and **ZIP** targets are **arm64**. Open the DMG and drag
  Paintwarden to Applications, or extract the ZIP and move the app to Applications.
  Neither package supports Intel Macs. The ZIP is an alternative package of the
  same app, not a Windows-style portable target.
- **Windows:** **Windows 10 or later, 64-bit**. The current release workflow
  builds on `windows-2022` (x64), without an architecture override, producing
  an **x64 EXE (NSIS)**. Check the architecture on the actual release asset;
  Electron's upstream arm64 support does not mean we publish an arm64 installer.
  The configured defaults are **one-click**, **per-user** installation for the
  current Windows account (`oneClick: true`, `perMachine: false`). There is **no
  interactive all-users/per-machine selection or installation-folder picker**.
  `allowElevation` and `allowToChangeInstallationDirectory` describe assisted
  installers; they do not add those screens to our one-click installer. No MSI
  or portable Windows target is configured. This is not an assisted installer
  offering a choice between per-user and per-machine installation.
- **Linux:** no Linux desktop installer is currently configured. Upstream
  Electron 45 supports **x64/arm64** on major distributions such as **Ubuntu,
  Fedora and Debian** only while **both Chromium and the distribution vendor**
  support the version **without a paid subscription**. Its pinned README does
  not give a numeric glibc floor or a timeless list of minimum distro versions.
  We therefore do not invent one or substitute Chromium's minimum-version list
  for Electron's additional vendor-support condition. **No minimum Linux distro
  or glibc version is release-certified for Paintwarden desktop.** The website
  explains this upstream policy without offering a Linux download/button.
  Self-hosted Docker is a separate installation method, not a Linux desktop
  package, and its host requirements are not Electron desktop requirements.

The normal Windows per-user installation does not request machine-wide elevation.
This does not promise that organizational policy/security software will never
ask for permission. NSIS also has command-line capabilities (for example `/D=`
for a directory override); the absence of a directory **picker** is not a claim
that command-line overrides are impossible. Changing packaging defaults, custom
NSIS scripts, release architectures or Electron requires reviewing this page
and the website translations together.

## Evidence (retrieved directly via HTTP, 2026-11-29)

The app currently pins **Electron 45.1.0** and **electron-builder 26.18.1** in
`apps/paintwarden-electron/package.json`. `electron-builder.cjs` spreads that
build configuration and changes signing/icons, not the installer modes.

First-party upstream sources, retrieved with `curl -fLsS` (no search results):

1. [Electron v45.1.0 README, Platform support](https://raw.githubusercontent.com/electron/electron/v45.1.0/README.md):
   “macOS (Ventura and up)” and “Windows (Windows 10 and up)”; upstream Windows
   binaries are x64 and arm64. Linux binaries are also x64/arm64 and built on
   Ubuntu; Linux support requires both Chromium and distro-maker support without
   a paid subscription. This is the runtime policy, not our asset list.
2. [Electron v45.1.0 breaking changes](https://raw.githubusercontent.com/electron/electron/v45.1.0/docs/breaking-changes.md):
   “macOS 13 (Ventura) or later will be required to run Electron v44.0.0 and higher.”
   This rules out copying the older macOS 12 minimum from Electron 38–43.
3. [electron-builder 26.18.1 NSIS options](https://raw.githubusercontent.com/electron-userland/electron-builder/electron-builder%4026.18.1/packages/app-builder-lib/src/targets/nsis/nsisOptions.ts):
   `oneClick` defaults to true; `perMachine` defaults to false; elevation and
   directory selection are assisted-installer options.
4. [electron-builder 26.18.1 NsisTarget implementation](https://raw.githubusercontent.com/electron-userland/electron-builder/electron-builder%4026.18.1/packages/app-builder-lib/src/targets/nsis/NsisTarget.ts):
   `oneClick = options.oneClick !== false`; per-machine mode requires
   `options.perMachine === true`. Allowing a directory picker with one-click
   explicitly throws a configuration error.
5. [electron-builder 26.18.1 one-click template](https://raw.githubusercontent.com/electron-userland/electron-builder/electron-builder%4026.18.1/packages/app-builder-lib/templates/nsis/oneClick.nsh):
   `initMultiUser` selects `setInstallModePerUser` unless
   `INSTALL_MODE_PER_ALL_USERS` is defined; only the install-progress page is
   declared (apart from an optional license page).
6. [electron-builder 26.18.1 multi-user helpers](https://raw.githubusercontent.com/electron-userland/electron-builder/electron-builder%4026.18.1/packages/app-builder-lib/templates/nsis/multiUser.nsh):
   the per-user install root uses `UserProgramFiles` (fallback
   `$LocalAppData\Programs`), and `/D=` can override the path.

Repository evidence: `apps/paintwarden-electron/package.json` specifies macOS
DMG/ZIP arm64 and Windows `nsis`, with only shortcut/uninstall names under `nsis`;
`.github/workflows/release.yml` runs desktop packaging without architecture flags.
The lightweight `apps/paintwarden-site/tests/download-requirements.test.mjs`
checks those assumptions, locale coverage and the continued default-off gate.
It does not build installers or certify OS compatibility.
