# Merge upstream/main into master — 2026-12-17

## Goal

Merge latest `upstream/main` (`00a98a03cbb`, 2026-12-17) into the fork's `master` (`1d4052fbbf9`).
Verify check, focused tests, build and boot, then fast-forward `master`, push, and start the idle
relaunch watcher.

Predecessors: [`merge-upstream-main-2026-12-11.md`](./merge-upstream-main-2026-12-11.md) and
[`merge-upstream-main-2026-12-06.md`](./merge-upstream-main-2026-12-06.md) (their Findings apply:
`vp` version, lockfile via `--no-frozen-lockfile`, i18n scripts, suppression syntax, mock
allowlist, Windows-only failures).

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-12-17`, branch
  `merge/upstream-2026-12-17` from `master` `1d4052fbbf9`.
- `git merge --no-commit --no-ff upstream/main`: 2471 upstream commits, fork 495 ahead;
  138 conflicting files (2 modify/delete).
- Helper scripts copied into this session's scratchpad: `merge_json.py`, `carry_i18n.py`, `hunks.py`.

## Conflicts

- 22 i18n catalogs: `merge_json.py`, regenerate after code.
- `pnpm-lock.yaml`: take upstream, then `CI=true vp i --no-frozen-lockfile`.
- Code: server 48, web 38 (minus catalogs), mobile 9 + nitro 3, client-runtime 13, contracts 4,
  desktop 4, shared 1, provider-core 1, oxlint plugin 1, docs 4.
- modify/delete: `TaskCancelUsageLimit.integration.test.ts`, `supervisor.test.ts`.

## Findings

- **G3 (web + docs) done:** `vp run check` clean on its paths; 94 unit tests pass (browser test
  not run: no Playwright headless shell here). ThreadDetailsUsage rebuilt on upstream's
  per-provider groups: fork's by-window-length rows and shared weekly pace line gone, history is a
  single toggle in the thread's provider group. Sidebar keeps the fork's own partition loop
  (upstream's shared `partitionThreadList` lacks Blocked/Scheduled/priority/hidden envs).
- **Upstream removed the fork's sync `m` resolver** (`i18n/messages.ts`). 8 fork-only web files
  still import it: PasskeyEnrollmentOffer, QueuedMessageTriggerPicker, useQueuedMessageComposer,
  usagePresentation, PublicAccessSettings, SidebarFocusBar, threadChipContextMenu.logic,
  useBlockThreadActions. Fixed with upstream's pattern: `useMessages()` inside components and
  hooks, `mSource` as the default resolver in logic and non-React code; check clean.
- **Duplicate provider auto-update:** upstream's "Automatically update provider CLIs"
  (Providers → Advanced) vs the fork's "Update providers automatically" (Maintenance). Both kept
  for now; open question 1.

- **G4 (client-runtime, mobile, desktop) done:** check clean; focused tests pass. Fork ladder
  tests moved into `stories/ConnectionLifecycle.story.ts` (fail without the decay, verified).
  Fork shell-stream diagnostics moved into `environmentShells.ts`. Fork block/priority/tag
  commands rebuilt on upstream's `threadCommand` pattern.
- **Upstream removed shared-settings sync** (#56108, `7e935590a05`): `SHARED_SERVER_SETTING_KEYS`
  is gone, so the fork's pace settings are now per environment. Taken as upstream's design.
- Mobile blocked threads always park in Snoozed (upstream dropped `snoozeEnvironmentIds`).

- **G2 (server rest + packages) done:** check clean on 30 files; contracts/shared/provider-core
  100/100; server 241/247 with 6 Windows-only failures in upstream-identical code (2 known
  ProviderRegistry PATH, antigravity symlink EINVAL, UsageService escaped path,
  RepositoryIdentityResolver includeIf gitdir). `ws.ts` rebuilt on upstream's split handler
  layers with a `layerForkWsRpc` for fork RPCs. `usageScanCache` bumped to v22 (both sides had
  used v19). Upstream's RepositoryIdentityResolver replaces the fork's spawn-storm fix.
  Mock allowlist: upstream + 8 fork files. `testkit/McpToolkitSupport.ts` provides
  `LinkedThreadState.layerWithoutLinks`.
- Two idle provider auto-updaters now exist: fork `ProviderAutoUpdater.ts`, upstream
  `ProviderAutoUpdate.ts` (same as open question 1).

## Decisions

1. **One provider auto-updater: upstream's, patched to wait per provider** (user, 2026-12-18).
   `ProviderAutoUpdate.ts` checks `KeepAwake.instancesHaveWork` for the instances of that driver
   instead of the whole machine, and tries a due release every minute instead of every 30.
   Queued runs do not block it, since pacing can hold them for hours. The fork's updater,
   `runWhenIdle` and the Maintenance setting are gone; `ProviderSessionManager.ts` and
   `providerMaintenanceRunner.ts` match upstream again.
   - Upstream closes idle sessions before installing only for Codex and OpenCode, the CLIs whose
     running process needs the old files. Others update beside open sessions, which stay on the
     old version until they end. New sessions wait for the install with every provider.
   - Work on other T3 servers on the machine no longer blocks an update. This server still
     publishes its own work lease, so a stock T3 server here keeps waiting for us.
   - The one-day wait and the retry count are saved in `<stateDir>/provider-auto-update.json`
     (user, 2026-12-18). Upstream keeps them in memory, so a server restarted daily would never
     install anything. A release that failed twice now stays skipped across restarts too.

## Progress

- [x] Worktree + start merge
- [x] i18n catalogs, lockfile, web package.json, UsageLimitSources.ts; `vp i` done
- [~] Code conflicts via 4 helpers (G1 server orchestration, G2 server rest + packages, G3 web +
  docs, G4 client-runtime + mobile + desktop; brief in the session scratchpad). All four hit
  the weekly limit 2026-12-17 ~late PM; 22 files still had markers on 2026-12-18; resumed.
- [x] All 4 groups resolved; no markers; staged (`git add -A`, dedicated worktree)
- [x] i18n generate (web: 2 new keys hand-translated, 4 fork keys dropped), `vp fmt`, i18n:check
- [x] Full `vp run check`: 47 errors in 19 auto-merged files fixed by helpers; now clean
      (9159 files). i18n:check clean.
- [x] Merge commit `2fc19ac6026`; story fix `07846695fa0` (ShellSync status story: fork's
      5 s productive-connection rule, connection now holds 5 s before the drop)
- [x] `vp run build:desktop` 6/6; built server on an empty `--base-dir`: `/health` 200 in 4 s,
      stopped by PID
- [x] Package suites: contracts 149/149, client-runtime 1842/1842 (after story fix); shared 6
      and provider-core 5 failures, all in files byte-identical to upstream (Windows paths,
      rotation timing, thread links)
- [x] Full server suite: hit the 1 h tool limit (GitVcsDriverCore alone took 20 min under
      load). 11 files had failures, all Windows/env: storageCleanup 38, GitVcsDriverCore 13 (EBUSY
      temp dirs, ssh), HandoffGit 3, adapters with `C:\workspace` vs `/workspace`, ServerBrowser
      (no Playwright shell), known ProviderRegistry PATH and UsageService path. Isolated reruns:
      ClaudeAdapter binary-update fails with upstream's ClaudeAdapter.ts too.
- [x] `check:changed`: check, format, i18n, knip, unused patches, react compiler, astro, graphql
      all pass; tests killed at its 900 s limit ("not a check failure"), as in past merges
- [x] `master` fast-forwarded to `07846695fa0`, 2026-12-18 ~3:55 AM PST
- [x] Pushed `master` at `5207458fa86`; idle watcher via WMI, pid 32740, 2026-12-18 4:09 AM PST
      (7 threads busy then; relaunches after 2 quiet minutes, `vp i` runs because the lockfile moved)
- [x] The dev machine runs the merge: `C:\temp\t3runs\20261218-124536`, backend up after the user's own
      relaunch at 12:45 PM PST. The machine had rebooted at 12:22 PM (the watcher died with it), and
      `vp i` failed twice first on empty `package.json` files under `node_modules`
      (`ERR_PNPM_CMD_SHIM_PARSE_MANIFEST`).
- [x] User rejected the merged usage panel (2026-12-18): side-by-side progress tiles. The history
      chart is now the display, one per limit length, full width, with the readings as its legend.
      Only limits without recorded history keep a bar. The on-click/always setting is gone.
- [x] Auto-updaters merged into one (Decisions 1)
- [x] Charts and the updater live on the dev machine: the watcher relaunched it, backend up 2026-12-18 5:08 PM PST
      (`C:\temp\t3runs\20261218-170141`)
- [x] Release wait survives restarts (Decisions 1)

## Things not to do

- Don't build in the main checkout while the app runs from it.
- Don't start a server from the worktree against `~/.t3/userdata`.
- Don't start a second idle watcher.
