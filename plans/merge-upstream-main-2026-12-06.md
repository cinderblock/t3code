# Merge upstream/main into master — 2026-12-06

## Goal

Merge latest `upstream/main` (`5ff8b08f4c`, 2026-12-06) into the fork's `master`, verify
typecheck, lint, focused tests, build and boot, then fast-forward `master` and start the idle
relaunch watcher.

Predecessor: [`merge-upstream-main-2026-11-29.md`](./merge-upstream-main-2026-11-29.md).

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-12-06`, branch
  `merge/upstream-2026-12-06` from `master` `0e5214b121`.
- `git merge --no-commit --no-ff upstream/main`: 1952 upstream commits, fork 444 ahead;
  119 conflicting files.

## Conflicts

- 20 i18n catalogs (web 29 hunks each, mobile 8 each): 3-way JSON key merge by script.
- `UsageLimitSources.ts`: binary (literal NUL in fork code); NUL-swap + `git merge-file`.
- Code: web Sidebar (17) / SidebarThreadRow (7) / Sidebar.logic, mobile thread list v2,
  ThreadDetailsUsage, client-runtime shell/vcs, composer, server orchestration/usage/vcs, keybindings.
- Docs: 4 `docs/user/*.md`.

## Findings

- In Git Bash, `vp` resolves to `apps/desktop/node_modules/.bin/vp`, which fails with
  `No usable pnpm was found on PATH`. Prepend `~/.vite-plus/bin` to PATH for `vp i`.
- i18n catalogs: `scratchpad/merge_json.py` 3-way key merge, then `vp fmt` (oxfmt keeps short
  arrays inline; `json.dumps` does not). Result is upstream + 406 fork keys (web), + 41 (mobile).
- Upstream `c4c0b716c2` deleted ~21k "low-value" tests. Where the fork had edited a deleted test,
  the hunk shows ours-only. Took the deletion and kept only fork-added tests (supervisor ladder,
  entities provider-thread, threadSnoozed usage-reset + effectiveBlocked, threadBlockReleased,
  desktop quit-warning, preview external links).
- Upstream `composer.sendAndNextThread` (mod+enter, next in list) differs from the fork's
  `composer.sendAndNextWaiting` (alt+enter, next waiting on you): both kept.
- `UsageLimitSources.ts`: upstream replaced `Equal.equals` with `samePlainValue`; fork's
  `carrySourceRestarts` publish uses it now.
- `vcsStatusRevalidation`: upstream's generic `makeInput` replaces the fork's `localOnly` flag;
  web passes `localOnly: true` through `makeInput`.
- `session.ts`: upstream moved pings into `withIdleOnlyClientPings`; the fork's ping-timeout
  crash-log diagnostic moved into its `onPingTimeout`.
- `shell.ts`: fork stream diagnostics kept, rebuilt on upstream's
  `applyShellStreamEventsWithStatus` (missing patch target → snapshot required) and sync watchdog.
- `threadSettled.ts`: GT v12 renamed `MFunctionType` → `M`.
- **GT v12** (upstream `b4b58d231c`): `gt`/`msg` are template tags; `gt("x {a}", {a})` and
  `msg("x", { $context })` no longer type-check. ~176 fork call sites in web and the mobile fork
  files were converted (codemod). `i18n:generate` then re-hashed ~270 web / 30 mobile keys;
  `scratchpad/carry_i18n.py` copied translations from dropped keys with the same English
  (ICU `{x}` → tree), recovering ~245 of ~265 per web locale. The rest (plurals) are English seeds.
- Upstream added `ShellWirePolicy` tables (`orchestrationV2ShellWire.ts`) and a patch-field map in
  `orchestrationV2.ts` that must list every shell field: fork `priority`/`blockedOn` ("keep", not
  "null": absent ≠ null for parity) and project `labels`.
- Upstream `withShellReceipt` on thread commands: fork `unblock`/`setPriority`/`setTag` use it.
- Fork's connection-ladder decay: upstream's new "publishes each step of a reconnect once" test
  needs the session to hold 5 s before closing, as the fork's other quick-retry test does.
- `threadSnoozed` usage-reset test expected resets last, but "indefinite" is last (already so
  on master): test slices `-3, -1`.
- `provider-core` `instanceEnvironment`/`maintenanceResolver` tests fail on Windows on master
  too (8 tests); not from this merge.
- New upstream `apps/mobile-nitro` calls `sortInboxThreadsByReturn` with the old 2-arg form;
  passes `DEFAULT_SIDEBAR_INBOX_SORT_DIRECTIONS` and `now`.
- Server: the wire-benchmark integration test needed mocks for the fork services
  (`PublicAccess`, `QueuedMessageService`, `ThreadUsage`, `UsageHistoryRecorder`).
- Web sidebar: upstream moved partitioning into client-runtime `partitionThreadList` (no
  blocked/scheduled shelves, no priority). The fork keeps its local `partitionSidebarThreads` on
  top of `filterVisibleThreadListThreads`. Folding blocked/scheduled into client-runtime is a
  possible follow-up.

- `isAutoSettlementCandidate`: upstream `ff26e6a632` deliberately dropped its snooze guard so a
  merged PR settles a snoozed thread (inactivity still waits, later in `resolveAutoSettlementAt`).
  The resolution had re-added it; removed, fork `blockedOn` guard kept.
- Master's own `fix(pace)` commits broke 25 `ThreadSettlementService` tests: the test's
  `ProjectionStoreV2` mock lacks `getUsagePaceHeldRuns`/`getHeldQueuedRuns`. Fixed in a separate
  commit after the merge.
- Checks: typecheck 43/43, lint 0 errors, fmt clean, `i18n:check` clean. Focused tests: web,
  mobile, desktop, client-runtime 2172/2183; server 585/605. Every remaining failure is also on
  master or is an unchanged upstream test that breaks on Windows (path separators, CRLF,
  `__DEV__`, JSON-escaped paths): ThreadLaunchService ×4, HandoffGit ×2, UsageService ×1,
  checkout-new-task-branch ×5, Manager readArtifact ×3 + postBody, DesktopWindow, layer.test,
  SettingsScheduledTasksRouteScreen.

## Progress

- [x] Worktree + start merge
- [x] i18n catalogs (regenerate after code)
- [x] UsageLimitSources.ts
- [x] packages/, apps/desktop conflicts (me); server, mobile, web via forks
- [x] Docs conflicts
- [x] `CI=true vp i`, typecheck, lint, focused tests
- [x] Merge commit `5d900a7bbf`; pre-existing settlement mock fix `17c0e95607`
- [x] `vp run build:desktop` 6/6
- [x] Boot: `migrate-dev-db` applied migrations 121–133 to the copy. The built server was booted on
      an empty `--base-dir` instead (a copied DB resumes pending turns, see ISSUES.md): `/health`
      200 in 4 s, no errors, stopped by PID
- [x] `master` fast-forwarded to `17c0e95607`, 2026-12-06 6:05 PM PST (02:05Z)
- [x] Pushed `master` to origin (`071bc912fa`), 2026-12-06 6:18 PM PST (02:18Z); it started no CI run
- [x] Idle watcher started via WMI, pid 49236, 6:17 PM PST (02:17Z)
- [ ] Relaunch (watcher fires once nothing is busy for 2 min)

## Things not to do

- Don't build in the main checkout while the app runs from it.
- Don't start a server from the worktree against `~/.t3/userdata`.
- Don't start a second idle watcher.
- Don't look for a running watcher by matching `restart-t3-when-idle` in pwsh command lines:
  the query's own pwsh matches. Read `C:	emp	3runs
  estart-when-idle.log` instead.
