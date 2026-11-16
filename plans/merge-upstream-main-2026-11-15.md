# Merge upstream/main into master — 2026-11-15

## Goal

Bring `master` up to date with `upstream/main` tip `6b7027b1f4` (fetched 2026-11-15 evening
PST): 2,233 commits since the 11-06 merge (upstream `257e4073c1`). User asked "merge latest".

Predecessor: [`merge-upstream-main-2026-11-06.md`](./merge-upstream-main-2026-11-06.md) — read
its Findings and Things not to do.

## Environment / context

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-11-15`, branch
  `merge/upstream-2026-11-15`, from `master` = `8afaedcf72`.
- Shared checkout stays on `master` until the fast-forward. Use the worktree's own
  `node_modules/.bin/vp`.
- Server package name is `t3` (not `@t3tools/server`) for `--filter`.

## Decisions already made (don't re-ask)

- Merge, not rebase; dedicated worktree; `master` moves only once verified.
- Telemetry stays off for this fork.
- Push to origin only when the user says.
- `pnpm-lock.yaml`: take upstream's, regenerate with `vp i` (fork adds `@levischuck/tiny-cbor`).

## Conflicts (108 files, 158 hunks)

Split across four agents by area: server orchestration/usage/provider; server
auth/mcp/peer/vcs/ws/misc; web + docs; contracts/client-runtime/shared/mobile/desktop.
Notes per area go below as they report.

## Progress log

- [x] Worktree + merge started (108 conflicts)
- [x] `packages/client-runtime/package.json` (both exports), `pnpm-lock.yaml` (upstream)
- [x] **Conflicts resolved.** (History:) All four agents died at 2026-11-15
      ~evening PST with "weekly limit, resets Nov 20 2 AM PST". State: 34 files have no markers
      left but are NOT staged (unreviewed: an agent may have stopped mid-thought, so review each
      diff against both sides before `git add`); 72 files / 113 hunks still have markers. Full
      list: `git diff --name-only --diff-filter=U` in the worktree, plus
      `grep -c '^<<<<<<<'` per file. Agent area split is in "Conflicts" above.
- [x] Agents resumed via SendMessage after usage came back (same agent ids, context intact).
- [x] `CI=true vp i --no-frozen-lockfile` done (10.5 min); lockfile has `tiny-cbor` again.
- (old) `vp i` — first attempt with `CI=true` failed: frozen lockfile vs upstream lock (fork's
  `@levischuck/tiny-cbor` missing). Rerun as `CI=true vp i --no-frozen-lockfile`, after
  conflicts are resolved.
- [x] typecheck: contracts, shared, client-runtime, t3, web, desktop, mobile (clean but known new Date)
- [x] Tests beside conflicted files. Load flakes (ThreadLaunchService, userInputAttachments,
      runtimeLayer "restarts") pass on rerun. Two new upstream tests fail on Windows only
      (externalLauncher PowerShell reveal, RepositoryIdentityResolver "repo "): ISSUES.md.
- [x] Merge commit `eb84ed2ec5` + `670d4a2261` (ISSUES.md) on `merge/upstream-2026-11-15`.
- [x] Other thread committed its usage work (`4242e9012c`, `422867c4c2`); merged `master` back
      into the branch (`687424fd57`, 4 conflicts in usage-limit pace/restart code). Typecheck
      clean; usageLimits, ProviderRegistry, UsageLimitSources, web usage tests pass.
      `master` fast-forwarded to `687424fd57` 2026-11-16 ~12:40 AM PST.
- [x] Idle restart watcher started 2026-11-16 12:40 AM PST (08:40Z), pid 12008, via WMI; log
      `C:	emp	3runs
  estart-when-idle.log`.

## Findings / gotchas

- `apps/server/src/usage/UsageLimitSources.ts` diffs as binary in git (both sides edited it, no
  3-way merge). Resolved by taking ours and `git apply`-ing `git diff --text` of the other side.
- provider-core `maintenanceResolver.test.ts` / `instanceEnvironment.test.ts`: 6 Windows
  failures on `master` too, not from the merge.

- Packages/mobile/desktop agent done (27 files staged). Followed upstream's removals of
  `legacySidebarEnabled`, `planModeEnabled`, mobile ToolCallVisibility/Legacy sections,
  `needsCursorKeychainAccess` (none fork features). Upstream #33042 makes never-run threads'
  runtime `null` (fork had `"completed"`); fork test updated. Fork `previewAutomation`
  `screenshot` kept nullable next to upstream `fullScreenshot` — watch server/desktop typecheck.
  Desktop `DesktopClientSettings.test.ts` symlink test fails on temp-path mismatch — fails on
  master too (pre-existing, Windows), not a merge regression.
- Web/docs agent done (33 files staged, 242 non-browser tests pass, no typecheck yet). Upstream
  removed plan mode (#33131): fork plan follow-up / `/plan` `/default` slash paths dropped, not
  revived. Upstream removed the terminal floating selection button, so fork's RTL Cite fix
  (`4f581b52c7`) is gone with it. Sidebar empty-state: fork filter-hidden branches folded into
  upstream's moved block. Passkey offer + block dialog host now also mount on /welcome.
- Server orchestration agent done (24 files). No migration id collision: fork migrations live in
  `t3fork_migrations` (`ForkMigrations.ts`). `Sqlite.ts` takes upstream's ownership-lock
  restructure plus `runAllMigrations` (upstream then fork); added `hasPendingForkMigrations()`
  so the CLI-as-owner path locks when only fork migrations are pending. `aliasUsageModel` got
  upstream's rate-naming as an optional 3rd arg. Idle compaction on an archived thread now fails
  (logged as skipped). `agentContextBudget.json` measured 5930/7324/51932 — re-measure at end.
- Lead fixes after typecheck: queue path (`useQueuedMessageComposer`) now carries upstream's
  reply-to reference and `DEFAULT_INTERACTION_MODE`; ServerBrowser snapshot generic annotated
  (fork nullable screenshot broke union subtype reduction); test fixtures for removed/added props.
  Typecheck clean for all packages except known `UsageLimitRecoveryWorker.test.ts` new Date.

## Things not to do

- Don't rebase master onto upstream.
- Don't start a server from the worktree against `~/.t3/userdata`.
