# Merge upstream/main into master — 2026-11-29

## Goal

Merge latest `upstream/main` (`e903958797`, 2026-11-29) into the fork's `master`, verify build +
boot, then start the idle relaunch watcher.

Predecessor: [`merge-upstream-main-2026-11-24.md`](./merge-upstream-main-2026-11-24.md). That merge
(v0.1.12, `9827aba4b4`) was resolved and staged but never committed; no thread owned it any more.

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-11-24`.
- `merge/upstream-2026-11-24` = `6aa9be7ad9`: the 11-24 resolution committed as-is.
- `merge/upstream-2026-11-29` branched from it; `git merge --no-commit upstream/main` (1418 more
  commits), 45 conflicting files.

## Conflicts

- 10 web i18n catalogs: 3-way JSON key merge (`merge_json.py` approach from 11-24).
- Code: mobile thread list (4 files), server orchestration (Orchestrator, ThreadMessageIntake,
  UsageLimitRecoveryWorker, server.ts, cli/thread.ts, VcsStatusBroadcaster), usage
  (`UsageLimitSources.ts` no markers), web Sidebar/SidebarThreadRow (9), thread details (4),
  composer, contracts settings, client-runtime threadInbox/threadSettled.
- Docs: 8 `docs/user/*.md`.

## Findings

- `UsageLimitSources.ts` holds a literal NUL as a map-key separator (fork code), so git treats
  it as binary. Merged by swapping NUL for a placeholder, `git merge-file`, swapping back: clean.
- `packages/shared/src/shell.ts` takes upstream: its 30 s lookup cache replaces the fork's
  permanent spawn-resolution cache (`740898bea0`), whose presence failed upstream's new test.
- Thread details: upstream made blocks reorderable (`THREAD_DETAILS_BLOCKS`); fork's `organize`
  and `threadUsage` blocks registered there. `threadDetailsItems.test.ts` expectation updated.
- Mobile `state/usage.ts` lost its `useAtomValue` import (upstream switched to
  `useAtomValueWhileVisible`); fork's `useThreadSnoozeUsageResets` still needs it.
- Fixed the long-standing `new Date` in `UsageLimitRecoveryWorker.test.ts:133` (DateTime).
- Typecheck 44/44 clean, lint 0 errors. Focused tests pass (client-runtime 48, contracts 34,
  mobile 92, web 1315 + sidebar 287, server 322).
- Upstream doc bug: `04_observability.md` linked a stale telemetry anchor; fixed `51bbd41181`.

## Progress

- [x] Commit the 11-24 resolution (`6aa9be7ad9`)
- [x] Start merge of `e903958797`
- [x] Resolve conflicts
- [x] `CI=true vp i`, typecheck, lint, focused tests
- [x] Merge commit `af640ba7ff`
- [x] `vp run build:desktop` 6/6
- [x] Boot: `migrate-dev-db` (migrations 103–120), built server answered 200 in ~1 s, no errors
- [x] `master` fast-forwarded to `51bbd41181`, 2026-11-29 9:43 PM PST (05:43Z)
- [x] Idle watcher started via WMI, pid 5216, 9:43 PM PST (05:43Z)
- [ ] Relaunch (watcher fires once nothing is busy for 2 min)

## Things not to do

- Don't build in the main checkout while the app runs from it.
- Don't start a server from the worktree against `~/.t3/userdata`.
- Don't start a second idle watcher.
