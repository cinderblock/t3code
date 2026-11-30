# Merge upstream/main (v0.1.12) into master — 2026-11-24

## Goal

Merge latest `upstream/main` (`9827aba4b4`, `chore(release): prepare v0.1.12`, 1088 commits) into
the fork's `master`, verify build + boot, then start the idle relaunch watcher.

Predecessor: [`merge-upstream-main-2026-11-20.md`](./merge-upstream-main-2026-11-20.md).

## Environment / context

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-11-24`, branch
  `merge/upstream-2026-11-24`, from `master` = `ba9f91b256`.
- 423 fork commits vs 1088 upstream. 87 conflicting files.

## Conflicts

- 20 i18n catalogs (web + mobile): 3-way JSON key merge by script.
- `pnpm-lock.yaml`: take upstream, regenerate with `CI=true vp i`.
- `agentContextBudget.json`: regenerate from its test.
- Upstream #41330 pruned/renamed `docs/internals/*` (`remote.md` → `05_remote.md`, etc.). Fork
  paragraphs (passkeys, plain-http peer links, idle auto-updater) need porting to the new files.
- `AGENTS.md`: upstream rewrote it; fork sections must be kept.
- Code clusters: server orchestration/project (ProjectStore 9 hunks), web Sidebar (11),
  usage (ThreadDetailsUsage 8, UsageLimitSources binary-ish), composer, settings, packages.

## Findings

- Catalogs merged by a 3-way JSON key merge
  (`scratchpad/merge_json.py`, run with `python -I -X utf8`; `-I` ignores `PYTHONUTF8`). Four
  values changed on both sides (sv/zh "resume now"); took upstream's.
- Upstream #41330 deleted the old `docs/internals/*.md`. Fork paragraphs ported, condensed, into
  `03_providers.md` (idle auto-updater), `04_environment-auth.md` (passkeys section),
  `05_remote.md` (plain-http peer links). Relative-link check over all `*.md`: clean.
- Post-resolution compile fixes: `server.ts` pipe hit 21 args (fork's
  `ProviderMaintenanceRunner.layer` now shares the `MilestoneHub` slot; upstream also imports the
  runner); graph snapshot reads the current branch itself (upstream dropped `currentBranch` from
  repository paths); `useRightPanelActions` needs `isGitRepo` back; `labels: []` in two upstream
  ProjectStore mocks; `rebuildMissingAndRefresh` in the auto-updater test registry; a missing `);`
  in `ThreadSettlementService.test.ts`; `ListFilterIcon` import; `gridRow` exactOptional.
- Lockfile needed `--no-frozen-lockfile` (fork's `@levischuck/tiny-cbor`), +16 lines.
- Typecheck clean (43 tasks) apart from the known `UsageLimitRecoveryWorker.test.ts` `new Date`.
  Lint: 0 errors.
- `keybindings.ts`: fork's `thread.nextWaiting` (ctrl+alt+] on Windows) now applies only outside
  the terminal, since upstream's new terminal-next uses the same key.
- Telemetry/relay tracing stay off by default (fork) with upstream's `DO_NOT_TRACK` handling.
- `AGENTS.md`: upstream folded "Additional tips" into Taste; kept only the fork-only sections.

## Progress log

- [x] Worktree + `git merge --no-commit upstream/main`
- [ ] Resolve conflicts
- [ ] `CI=true vp i`, typecheck, focused tests
- [ ] Merge commit
- [ ] `vp run build:desktop`
- [ ] Boot check
- [ ] Fast-forward `master`
- [ ] Idle watcher (`scripts/restart-t3-when-idle.ps1` via WMI)

## Things not to do

- Don't build in the main checkout while the app runs from it (swaps web chunks).
- Don't start a server from the worktree against `~/.t3/userdata`.
- Don't start a second idle watcher (refused anyway).

**Superseded:** committed as-is (`6aa9be7ad9`) and continued in [`merge-upstream-main-2026-11-29.md`](./merge-upstream-main-2026-11-29.md).
