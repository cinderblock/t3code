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
- [ ] Confirm the relaunch landed (`C:\temp\t3runs\restart-when-idle.log`)
- [ ] **Next:** fix fork lint debt (`no-untranslated-copy` and others), then
      `vp run i18n:generate` + translations, in this thread

## Things not to do

- Don't build in the main checkout while the app runs from it (swaps web chunks).
- Don't start a server from the worktree against `~/.t3/userdata`.
- Don't start a second idle watcher (refused anyway).
