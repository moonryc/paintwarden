# Dependency audit (2026-11-29)

Use pinned Node **22.23.5** and `npm ci`. CI reads `.nvmrc`; both Docker
stages use the same patch. Root and app engines require Node >=22.23.5.
The current 22.x release was checked against
[Node's release index](https://nodejs.org/dist/index.json), and the local macOS
binary was verified against its published SHA-256 checksum.

`npm audit --json` and `npm audit --omit=dev --json` were run before and after
the update. These are registry snapshots, not a claim that dependencies have
no undiscovered defects.

| Scope | Before | After |
| --- | --- | --- |
| All workspaces, including development tools | 22 moderate affected package entries | 21 moderate affected package entries |
| Production | 1 moderate affected package entry (Astro) | **0 vulnerabilities** |
| High / critical, either scope | 0 / 0 | 0 / 0 |

## Fixed

The website's **Astro 7.4.0 → 7.4.13** patch update removes both advisories
aggregated under the production Astro entry:

- [GHSA-mh32-jxcr-mh9f](https://github.com/advisories/GHSA-mh32-jxcr-mh9f), low:
  dynamic-tag attribute injection (affected through 7.4.4).
- [GHSA-r3h5-4585-7x3w](https://github.com/advisories/GHSA-r3h5-4585-7x3w),
  moderate: case-variant sibling read via the `@astrojs/node` image endpoint
  (affected through 7.4.6).

Astro 7.4.13 requires Node >=22.23.4. The new Node pin makes this a supported
upgrade, unlike the earlier experiment that retained Node 22.22.2. The site
remains a static build, without an SSR adapter or image endpoint.

The previous Astro exception and historical picomatch graph exception/snapshot
have been removed. `npm run audit:production` now rejects **every** reported
production vulnerability, including formerly exempt packages, and continues
to fail closed on malformed reports and registry/command errors. CI runs this
check. Raw `npm audit --omit=dev` also exits zero. The Docker and packaged
desktop server continue to exclude the website workspace.

The existing narrow override of **Nx's undici to 7.30.2** is retained. This
compatible 7.x update previously removed 18 undici advisories; no new override,
major toolchain upgrade or suggested downgrade was applied in this batch.
Third-party notices were regenerated for the updated lockfile and exact Node
license.

## Accepted development/build-only advisories

None of the packages below is in `npm audit --omit=dev`. Inputs and scope matter:
run development servers on loopback, do not expose build-tool servers publicly,
and review untrusted PRs before executing their scripts.

| Root advisory | Affected resolved packages | Decision |
| --- | --- | --- |
| [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), moderate globparts amplification | minimatch 10.2.5 and 9.0.9 | Consumers match repository-owned configuration/build globs, not HTTP/user/plugin-supplied patterns. Fix starts at 11.0.1; no patched 9.x/10.x is offered. Do not force a major matcher change across linting, codegen and packaging merely to silence audit. Revisit upstream compatible updates. |
| [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), moderate cancellation bypass | glob 13.0.7 under Storybook's React docgen Vite plugin | Build-time discovery is restricted to this checkout, not a service relying on AbortSignal as a security boundary. Patch begins at 14.0.2, outside the caller's range. Prefer an upstream plugin update over forcing it. |
| [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99), moderate esbuild development-server cross-origin reads | esbuild 0.18.20 under `@esbuild-kit/core-utils` → `@esbuild-kit/esm-loader` → drizzle-kit 0.31.10 | This legacy loader uses `transform` / `transformSync`, not the vulnerable development-server API. No old esbuild server is launched by migration/generation scripts. The suggested drizzle-kit 0.18.1 is a downgrade and deliberately not applied. |

The remaining **21 moderate affected package entries** are these three root
advisories plus npm's propagated dependency entries, not 21 separate exploitable
runtime flaws. Suggested major changes/downgrades of Nx, Electron Builder,
GraphQL Codegen and Storybook are outside this safe patch update. Repeat both
audit scopes before releases; re-triage new advisories rather than extending an
allowlist blindly.
