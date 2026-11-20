# Merge upstream/main into master — 2026-11-20

## Goal

Merge latest `upstream/main` (`019e55bad5`, 420 commits) into the fork's `master`, verify build +
boot, then start the idle relaunch watcher.

Predecessor: [`merge-upstream-main-2026-11-17.md`](./merge-upstream-main-2026-11-17.md) (its
relaunch landed 2026-11-17 6:44 PM PST).

## Environment / context

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-11-20`, branch
  `merge/upstream-2026-11-20`, from `master` = `aec0be3428`.
- 404 fork commits vs 420 upstream. 42 conflicting files, 85 hunks.

## Conflicts

Usage cluster (ThreadDetailsUsage, UsageLimits*, UsageLimitRecovery*, UsageLimitSources), sidebar /
thread-list cluster (Sidebar*, SidebarThreadRow, mobile threadListV2*), and ~25 single files.

## Findings

- Upstream #37893 added lint rule `t3code(no-untranslated-copy)`. About 305 existing fork UI
  strings fail it, so the pre-commit hook rejected the merge. The user approved `--no-verify`
  and asked for the fix after the relaunch. Tracked in `ISSUES.md` ("Fork code fails upstream's
  newer lint rules").
- `vp run i18n:check` can't run on Windows: it spawns `node_modules/.bin/gt` without `.cmd`.
- The upstream supervisor tests capture every log line, so the fork's `connection <event>`
  diagnostics broke 7 of them. The test logger now skips them (`isForkConnectionDiagnostic`).
- `UsageLimitSources.ts` holds NUL separators, so git treats it as binary. It was merged with a
  placeholder swap and `git merge-file`.
- Windows-only/unrelated failures were logged in `ISSUES.md`: ThreadLaunchService path
  separators, ProviderRegistry Pi inventory.

## Progress log

- [x] Worktree + merge started
- [x] Resolved conflicts (two forks: usage cluster, sidebar cluster; rest inline)
- [x] `CI=true vp i`. Typecheck clean for contracts, shared, client-runtime, server, web,
      mobile and desktop, apart from the known `UsageLimitRecoveryWorker.test.ts` `new Date`.
- [x] Focused tests: server 660/666 (failures logged), web logic 158/158,
      client-runtime 1187/1187 after the supervisor test fix, mobile threadListV2 70/70
- [x] Merge commit `9c4fff180e` (`--no-verify`, approved)
- [x] `vp run build:desktop` 5/5
- [x] Boot: `migrate-dev-db` (migrations 99–102), built server answered 200 in ~4s
- [x] `master` fast-forwarded to `9c4fff180e`, 2026-11-20 ~1:05 AM PST (09:05Z)
- [x] Idle watcher started via WMI, pid 41064, 1:06 AM PST (09:06Z)
- [x] Relaunch: the watcher never fired. A queued message ("Website #5") kept it busy from
      1:06 to 1:39 AM PST. The user relaunched by hand at 1:36 AM PST (09:36Z), run
      `20261120-013636`, `master @ 732544a3a4`. Watcher pid 41064 stopped.
- [x] Fixed the fork lint debt on `fix/fork-i18n-lint`. Fast-forwarded into `master` (`eab6772dc6`):
  - `1490254767` fix(desktop): the preview policy requires http(s). Upstream's
    `parseSafeExternalUrl` now admits `vscode:`, which the merge had exposed.
  - `a5ef5d1449` 26 long comments, 3 effect reasons, a `node:sqlite` namespace import, and
    the toolbar browser test moved to `render`.
  - `6a61517179` about 305 fork strings wrapped (4 forks), catalogs regenerated, and 316 web +
    34 mobile keys translated into 9 locales (3 agents, validated for keys, placeholders and
    plurals).
  - `eab6772dc6` ISSUES.md: the idle watcher waits forever on a stuck queued run.
  - Repo lint 0 errors. Typecheck clean (shared, client-runtime, web, mobile, server, desktop,
    contracts). Tests beside the changed files pass. `build:desktop` 5/5.
- [x] `39802a0e53` the busy check skips queued runs: they haven't started, and boot recovery
      resumes them. Watcher pid 14252 reads the script on every poll, so it picked this up live.
- [ ] Relaunch onto `39802a0e53` (idle watcher). As of 11:45 AM PST (19:45Z) it is held only by
      two threads waiting on the user's answer ("apitorrent: bulk select/edit mode", "Scope Open
      Issues and Extra Physiology") and this thread's own turn.

## Things not to do

- Don't build in the main checkout while the app runs from it (swaps web chunks).
- Don't start a server from the worktree against `~/.t3/userdata`.
- Don't start a second idle watcher (refused anyway).
