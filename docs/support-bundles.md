# Support bundles and bug reports

Settings → Help / About offers an opt-in preview before saving diagnostics. Saving or reporting does not upload the bundle. Bounded crash reports are automatically sent to your connected Paintwarden server (not a third-party service); it scrubs their private local details before storage. Only fail-closed event categories enter support exports. Review the saved file before attaching it to a public issue. The website guide links to GitHub Issues; a GitHub account and access to the repository are needed to submit an issue.

## Included

- App version, OS family, local/remote connection mode and selected language.
- Connected server version when available. Desktop startup/migration phase; the browser reports migration state as unavailable.
- Desktop ZIP: up to four bounded rotating logs each for the bundled server and desktop failures, plus `summary.json` with recent error **categories**. In remote mode these are this desktop's logs, not the remote server's logs; earlier local-session event categories may be present.
- Desktop ZIP also includes redacted `crash.log` and its rotated copies from the persistent local data directory in local mode. Remote desktop bundles do not read remote server logs.
- Browser/Docker: the JSON summary includes up to 200 recent redacted crash entries from the connected server **only for its signed-in owner**, even when vault sign-in is disabled. Other visitors, unavailable servers and older servers still allow the basic summary. It never downloads raw stdout/server logs, vault data or migration state.

## Redaction model

Raw logs are private local recovery material and can contain setup codes, credentials, SQL, paths and vault content. The exported logs are a **fail-closed projection**, not a regex best effort: only fixed startup phases and coarse error categories survive; all free text, stack traces, SQL, URLs, identifiers and unknown lines are omitted. Home paths are removed entirely (rather than sharing even a `~/…` suffix that might contain a vault name). No email addresses, cookies, authorization headers, tokens, passwords/hashes, setup codes, paint/miniature names, notes or data files are exported. Adding richer log fields requires a new allowlist and privacy tests. The fixture test covers each sensitive kind and malformed/future lines.

Raw desktop startup/server logs remain on the user's device, with existing bounded rotation (2 MiB each, three rotated copies per stream). The separate persistent `crash.log` is secret-scrubbed **before writing**, bounded to 256 KiB plus three rotated copies (at most 1 MiB total). It survives container recreation when `/data` is persisted. Export reads only these fixed filenames, refuses symlinks, caps each read, limits output to 2,000 event lines per file, and never reads the database, images, preferences, session store, environment or arbitrary files. The desktop save dialog writes only the redacted ZIP. Cancellation writes nothing.

## Report a bug

Settings, the app crash screen, and desktop startup recovery open the Paintwarden bug-reporting guide at `https://paintwarden.com/report-a-bug/?lang=CODE`. The URL contains **only** the validated selected language (one of the 13 supported languages; unsupported values fall back to English). App/server versions, OS, connection mode, logs, server addresses, error messages, vault data and credentials are not sent. Desktop constructs the URL in the main process, verifies an exact HTTPS website path/query allowlist, and opens the external browser with `shell.openExternal`; the renderer cannot supply an arbitrary URL. The browser opens a new tab synchronously with `noopener,noreferrer`, without fetching diagnostics first.

The guide explains what to include and links to GitHub Issues. Opening it does not submit a report or attach anything; sharing details, screenshots or a reviewed support bundle is a separate action. **Save support bundle** remains available in the report dialog. Desktop also offers **Open logs folder** there when supported; opening that local folder does not upload anything, and its raw logs are private recovery material, not safe public attachments.

## Local crash recorder

Server startup failures and fatal uncaught exceptions/unhandled rejections are written synchronously before Node's existing fatal exit behavior. React rendering failures, browser error events and unhandled promise rejections send best-effort reports to the connected server; repeated identical reports are deduplicated. An unavailable server never blocks recovery. Electron also records renderer/child-process exits and unresponsive windows in its bounded desktop log.

Each local crash entry has a timestamp, source, app version, fixed event kind, message, stack (including React component stack), route pathname and user agent. `appVersion` identifies the accepting server's release, including for client reports; a remote desktop app may run a different release. Before writing, the recorder scrubs recognizable credentials, bearer/JWT-like tokens, cookie values, setup codes, email addresses and long hex/base64 secrets, shortens home-directory prefixes to `~`, and strips route queries/fragments. No request headers, cookies, vault snapshots or data files are collected. Error text can still include arbitrary application context: **local crash.log is private recovery material**, not safe to share as-is.

Shareable support bundles and the owner-only recent-entry API apply the existing **fail-closed** category projection again: original messages/stacks/component names/routes/user agents never leave through that export. There is no include-details checkbox. Inspect a local stack privately to debug; the crash screen's optional Details also shows the original stack locally. Review screenshots before sharing.

`POST /api/diagnostics/crash` is an explicitly anonymous, write-only exception to vault sign-in, so setup/sign-in crashes can report too. It retains the API's same-origin check plus an allowed-host check even when sign-in is required (configure `PAINTWARDEN_ALLOWED_HOSTS` for named reverse proxies). It accepts at most 16 KiB, validates/caps fields, permits 10 reports per client per minute and 100 globally per minute, bounds client tracking and disk use. Proxy headers affect identity only with the existing explicit trust-proxy setting. `GET` on the same route requires an owner session and returns only recent re-redacted entries with `Cache-Control: no-store`.
