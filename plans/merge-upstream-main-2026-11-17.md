# Merge upstream/main into master — 2026-11-17

## Goal

User reported the relaunch after the 11-15 merge failed ("build/startup errors") and asked to fix
it, optionally merging upstream again. Fix the relaunch, merge `upstream/main` (`65accaf23c`,
306 commits), verify build + boot, relaunch.

Predecessor: [`merge-upstream-main-2026-11-15.md`](./merge-upstream-main-2026-11-15.md).

## Environment / context

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-11-17`, branch
  `merge/upstream-2026-11-17`, from `master` = `6af92f3fdb`.
- Running app: built from `0e0496f01b`, launcher pid 33776 (since 2026-11-16 12:45 AM PST).

## Findings

- Relaunch run `C:\temp\t3runs\20261117-172122` failed with "Another launch of T3 Code is still
  starting", not a code/build error. Two idle-relaunch watchers ran (every log line doubled from
  5:09 PM PST); both started `start-t3.ps1` in the same second. One lost the launch mutex (exit 1),
  the other was killed mid-build (exit `-1073741510`, STATUS_CONTROL_C_EXIT), abandoning the mutex.
  A probe at 5:40 PM PST got `AbandonedMutexException` (and so cleared it).
- Fix `6af92f3fdb`: watcher takes `Local\T3CodeIdleRelaunchWatcher`; a second one logs and exits.
  Tested with two scratch-root instances.

## Conflicts (8 files)

DesktopApp.test.ts, agentContextBudget.json, GitVcsDriverCore.ts, ws.ts, Sidebar.tsx,
mainAppLocation.ts, contracts rpc.ts, pnpm-lock.yaml.

## Progress log

- [x] Diagnose relaunch failure; watcher single-instance fix committed
- [x] Worktree + merge started
- [x] Resolve conflicts (lock: upstream; DesktopApp.test: upstream + fork QuitGuard;
      GitVcsDriverCore: both blocks; ws.ts/rpc.ts: fork `Upstream*` group names + upstream issues
      RPCs; mainAppLocation: `/issues` and `/now`; Sidebar: fork showAll + upstream
      routeKeyInPlace, dropped now-unused `resolveSidebarRowThreadId` import; budget: upstream)
- [x] `CI=true vp i --no-frozen-lockfile` (5.7 min). Typecheck: contracts, t3, web, desktop clean
      except known `UsageLimitRecoveryWorker.test.ts` new Date. Fixed new upstream `IssuesPage`
      missing fork `onAddGitGraph`/`gitGraphAvailable` props (same as PullRequestsPage).
- [x] Tests: DesktopApp 3/3, Sidebar.logic 114/114. GitVcsDriver.test 4 Windows failures
      (checkpoint bulk staging ×3, restores empty checkpoints) also fail on master; logged in
      ISSUES.md.
- [x] Merge commit `31f868a7f7`
- [x] `vp run build:desktop` in worktree: 5/5 successful
- [x] Boot: `migrate-dev-db` copy (migrations 97, 98 applied), built server answered
      `/.well-known/t3/environment` 200 within ~4s
- [x] `master` fast-forwarded to `31f868a7f7` 2026-11-17 ~6:30 PM PST
- [ ] Idle watcher started via WMI; confirm the relaunch lands (`C:\temp\t3runs\restart-when-idle.log`)

## Things not to do

- Don't build in the main checkout while the app runs from it (swaps web chunks).
- Don't start a server from the worktree against `~/.t3/userdata`.
- Don't start a second idle watcher (now refused anyway).
