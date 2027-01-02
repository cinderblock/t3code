# Sidebar: a host that isn't syncing shows as offline, not as cached threads

> **2026-12-24:** the host row is gone. The offline mark now sits in upstream's environment list in
> the project menu; the thread list still leaves out offline hosts' cached threads. See
> [sidebar-host-filter.md](./sidebar-host-filter.md).

## Goal

Requested 2026-12-08. The desktop on the dev machine showed the remote PC's threads from an IndexedDB shell
cache written 2026-12-04, for four days, as if they were live: the host filter read 54 and the
list showed old settled threads, while the remote PC had moved on. The user: "if we're not connected,
that should be reflected in the filters, not show cached data."

## Decisions already made (don't re-ask)

- (2026-12-08, user) A host that isn't connected is shown as such in the host filter, and its
  cached threads are not listed.
- Cached rows still bridge startup: while a host is connecting (or in its first two backoff
  retries, the same grace `allEnvironmentShellsBootstrappedAtom` uses), its cached threads show.
  Once the connection has settled offline, blocked, idle, or past those retries, they leave the
  list until the shell is live again.
- The host chip shows an offline mark and the word "offline" in place of the (cached) count.
  Offline hosts' threads don't count toward the "N hidden" total: the host filter isn't hiding
  them.
- Drafts on an offline host stay listed (they're local).
- Web/desktop sidebar only. Mobile keeps its own environment filter (not touched).

## Plan / steps

1. [x] Pure rule `isEnvironmentShellOffline({ shellStatus, connection })` in
       `apps/web/src/state/shell.ts`, tested in `shell.test.ts`.
2. [x] Atom `offlineShellEnvironmentIdsAtom` next to it.
3. [x] Sidebar: list filter uses hidden ∪ offline; host chip shows a wifi-off mark and
       "offline" instead of the count; `buildSidebarHostFilterEntries` leaves offline hosts out
       of the hidden total.
4. [x] i18n generate/check (translated es, fr, ja, ko, ru, zh), targeted tests, typecheck.
5. [ ] Check in the real app after the idle relaunch: the remote PC's chip reads "offline" and its
       stale threads are gone. (Skipped the isolated dev-server pass: faking an offline second
       host needs a second backend and pairing; the live app has a real one.)
6. [x] Commit.

## Findings / gotchas

- The shell cache (`t3code:connection-runtime` → `shell`) is shown whenever there's no live
  shell, with no age limit. The 12-hour `CACHE_RESUME_MAX_AGE_MILLIS` only limits _resuming_
  from it, not displaying it.
- The remote PC's cached shell on the dev machine: 54 threads, origin 0.1.13 / migration 119,
  `snapshotAt` 2026-12-04 10:14 AM PST (18:14Z). The remote PC answers
  `/.well-known/t3/environment` from the dev machine (0.1.14, migration 130), so why the desktop's own
  connection fails is still open.

## Open questions

1. Why the desktop's connection to the remote PC fails. Waiting on the Settings → Connections status.
