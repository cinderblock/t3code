# Merge upstream/main into master — 2026-12-21

## Goal

Merge latest `upstream/main` (`11a46f02b56`, 2026-12-21) into the fork's `master` (`0fe052f778b`),
verify, push, and get the dev machine and the second desktop running it once they are idle.

Predecessor: [`merge-upstream-main-2026-12-17.md`](./merge-upstream-main-2026-12-17.md) (its
Findings apply: lockfile, i18n scripts, Windows-only failures).

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-12-21`, branch
  `merge/upstream-2026-12-21`. 506 upstream commits; 67 conflicting files (22 i18n catalogs).
- Typecheck, lint and tests run on the build host (`rbuild`); build and boot stay on the dev machine.

## Decisions

1. **One host filter.** Upstream shipped its own environment filter in the project menu. It and
   the fork's host row now share upstream's `sidebarExcludedEnvironmentIds`; the fork's
   `sidebarHiddenEnvironmentIds` is read once to carry the old choice over. Hidden hosts that are
   missing from the catalog stay hidden until "All".
2. `keybindings.ts` is upstream's, plus one late default for the fork's `rightPanel.close`.
3. Auto-resume keeps both: the fork's early lift and upstream's 2/5/15 minute retries.

## Findings

- The fork's `sidebarHiddenProjectScopeKeys` was missing from upstream's new `pendingPreferences`
  merge in `uiStateStore.ts`, so a hidden project would not have been saved. Added.
- **Import cycle that only tests caught:** upstream made `preparingComposerImages` part of the draft
  store's graph; the fork's `composerLocalCommand` in `composerSend.logic` pulled in
  `ChatView.logic`, then `state/threads`, then the connection runtime. Typecheck, lint, build, and
  server boot all passed. The function now has its own file. Symptom: 49 web test files failing with
  `Cannot read properties of undefined (reading 'atom')`.
- The fork's partition loop still waited for a server config before trusting `settledOverride`,
  undoing upstream #57384. Only the browser tests caught it, so run them after sidebar merges.
- New upstream tests assume upstream defaults: telemetry on (fork: off), 4 status fetches (fork: 2),
  no fork settings in `policy/fixtures/current.json`. Tests and fixture updated, not the behavior.
- Migrations 162-173 took 5 s on a copy of the dev machine's real 8.9 GB database.
- `vp test run` for `apps/server` in one go ran past an hour on the build host; `--shard=i/8`, four at a
  time, takes about 13 minutes. The build host now has Playwright's headless shell 1248.
- To separate merge damage from old failures, run the same files on `upstream/main` and old `master`.

## Progress

- [x] Conflicts resolved, `vp i` done
- [x] i18n, format, `vp run check` clean
- [x] Web 5124 unit and 243 browser files, contracts, client-runtime, provider-core pass. Remaining
      failures all fail on old `master` or upstream too (ISSUES.md)
- [x] Desktop build; built server boots on empty data; web app pairs and loads in headless Chrome
- [x] Merge commit `a5004d57323`, plus the test-driven fixes after it
- [x] `check:changed` (on the build host, against `0fe052f778b`): every step passes except the tests, killed
      at its 900 s limit as in past merges; the suites ran separately
- [x] Pushed `master` at `5a24b64d25d`, 2026-12-21 8:24 PM PST
- [x] Merge worktrees and build host checkouts removed
- [ ] Dev machine relaunch: idle watcher started 8:24 PM PST, pid 24252
- [ ] Second desktop relaunch: hourly update task, started early through its fork thread

## Things not to do

- Don't build in the main checkout while the app runs from it.
- Don't start a server against `~/.t3/userdata`, or a second idle watcher.
