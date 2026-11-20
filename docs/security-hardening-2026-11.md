# MUXI security hardening handoff

Date: 2026-11-20

This branch contains an initial implementation pass for the authentication/secret-handling and IPC security review. It is intentionally isolated from `main`.

## Changed files

- `src/main/services/secret-store.ts`
  - Distinguishes missing secret file from unreadable, undecryptable, malformed, and invalid secret data.
  - Fails closed on corruption or unavailable OS encryption instead of treating the store as empty.
  - Adds a bounded file size and atomic temp-file write/rename.
  - Keeps secret values out of thrown error messages.

- `src/main/ipc/register-ipc.ts`
  - Routes all `ipcMain.handle` registrations through a single trusted-sender guard.
  - Checks that the sender belongs to a live BrowserWindow, is the main frame, and has the expected dev origin or packaged renderer file path.

- `src/main/services/provider-service.ts`
  - Adds best-effort compensation for secret-file/SQLite failures during create, API-key rotation, and delete.
  - Validates update fields before writing.
  - This is compensation across two persistence systems, not a true atomic transaction. Crash consistency still needs tests and possibly a reconciliation strategy.

- `src/main/ai/provider-adapter.ts`
  - Rejects URL userinfo, query strings, fragments, local/internal domain suffixes, and private IPv4/IPv6 literals (including common IPv4-mapped IPv6 forms).
  - Disables HTTP redirects so a configured public endpoint cannot redirect a credential-bearing request to another host.
  - Stops returning provider response bodies and raw network exception messages to the renderer.

## Important limitations — do not mark this as fully security-certified

1. DNS rebinding / DNS resolution to private IPs is **not fully mitigated** by this change. A follow-up should use a connection strategy that validates resolved addresses and guarantees the actual socket connects to an allowed address; a preflight DNS lookup alone is insufficient.
2. The IPC guard must be exercised in both development and packaged Windows builds. In particular, verify the exact packaged renderer path produced by electron-builder and the actual value of `VITE_DEV_SERVER_URL`.
3. Atomic rename and permission behavior must be tested on Windows, macOS, and Linux. Filesystem durability semantics vary.
4. Add automated tests for corrupt encrypted stores, safeStorage unavailable, write/rename failure, all IPC channels from untrusted frames/windows, IPv4/IPv6 private ranges, redirect behavior, and provider persistence compensation.
5. Review all other logging and diagnostics paths for secrets. This change reduces raw provider error exposure but is not a repository-wide secret-leak certification.

## Agent acceptance checklist

Run locally from a clean install:

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run e2e
```

Then perform manual checks:

- Existing provider keys remain usable after app restart.
- Adding, rotating, and deleting providers does not silently lose unrelated provider keys.
- Corrupting a copy of the encrypted secret file causes a clear error and never overwrites the original file.
- Provider API keys are never returned by `providers:list`, diagnostics, logs, or error summaries.
- All normal renderer operations work in dev and packaged app.
- An iframe or a second/untrusted BrowserWindow cannot invoke any `muxi:*` IPC channel.
- Public HTTPS provider works; localhost HTTP provider remains supported; private literal IPs and redirects are rejected.

Do not merge this branch until the Agent reports actual command output and fixes any compile/test regressions. DNS-to-private-address protection remains an explicit open security item.

## Integration update (2026-11-21)

Local integration and verification are recorded in `docs/security-integration-report-2026-11-21.md`.
The DNS-to-private-address gap described above has been addressed in the integration branch with
resolution-time validation and a pinned socket lookup; the remaining risks are listed in that report.
The PR itself has not been merged.
