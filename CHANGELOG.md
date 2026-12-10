# Changelog

Notable changes to Paintwarden are recorded here, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions follow [Semantic Versioning](https://semver.org/). Beta versions are previews, not stable releases.

## [Unreleased]

## [1.0.0-beta.1] - 2026-12-10

### Added

Welcome to the first public Paintwarden beta! It helps you keep your painting plans and collection in one place.

- Track your paint inventory, wishlist, and substitutes so you know what you already have.
- Organize miniatures with photos, painting stages, recipes, and color schemes.
- Reuse miniature templates and group miniatures into nested Projects, with folders for templates too.
- Add compatible paint catalogs, schemes, and templates through plugins, or create your own plugin to share. No catalog is bundled.
- Try **Swatch Scan**: tap a miniature photo to find similar paints or schemes. Lighting affects the suggestions, so treat them as a starting point.
- Use the **complementary paint tool** to find a base, complement, highlight, and shadow among paints you own, then save them as a scheme.
- Choose from 13 interface languages.
- Export backups with your photos and restore them when needed. Please keep a backup before trying a new beta.
- Use the desktop app on macOS or Windows, or self-host the browser app with Docker. Desktop apps can connect to their own local vault or an existing server.
- Persistent, bounded local crash diagnostics for server startup/fatal errors, browser rendering and promise failures, and desktop process failures. Support bundles include redacted crash event categories (server entries are owner-only); the crash screen offers local stack details. Local crash messages/stacks are secret-scrubbed for private debugging; shareable bundles exclude their original text.

### Changed

- Updated SVG selector parsing and WebSocket dependencies to address published security advisories.
- First-owner setup no longer requires a setup code by default: the first visitor can create the owner with a username and password of at least 12 characters. Restrict access until setup is complete so someone else cannot claim the vault first. Set `PAINTWARDEN_REQUIRE_SETUP_CODE=1` to restore the log-code requirement for non-loopback servers; local-only servers remain exempt.

### Known limitations

- This is an early preview: expect rough edges and tell us what goes wrong. Keep regular backups outside the app's data folder.
- Some beta downloads may be unsigned. macOS may require **Open Anyway** in Privacy & Security; unsigned Mac builds cannot auto-update. Windows may show a SmartScreen warning. Only open downloads from this project's GitHub Releases page.
- The interface translations have not all had a native-speaker review. Paint names and your own content are not translated.
