# Merge upstream/main into master — 2027-01-01

## Goal

Merge latest `upstream/main` (`2a5c9491266`, 2027-01-01) into the fork's `master` (`a7a40600356`). Asked for as "just the merge, before 2 AM; building and deploying can wait", so no desktop build, no relaunch, and no idle watcher.

Predecessor: [`merge-upstream-main-2026-12-21.md`](./merge-upstream-main-2026-12-21.md).

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2027-01-01`, branch `merge/upstream-2027-01-01`. 2,933 upstream commits; 181 conflicting files (22 i18n catalogs).
- Upstream's tip was fetched into `refs/merge-source/upstream-main`, because `git fetch --all` pulls every upstream branch (600+ MB).
- Typecheck, lint, and tests run on the build host (`rbuild`).

## Decisions

1. **Contracts barrel is gone** (upstream #64051). Fork modules are exported one by one from `packages/contracts/package.json`, and 89 files import them directly.
2. **Telemetry** uses upstream's new tiers, with `DEFAULT_TELEMETRY_TIER = "off"`.
3. **Provider auto-update** uses upstream's SQL release table. The fork's `provider-auto-update.json` is dropped, so a release already waiting restarts its day once.
4. **Plain http between peers:** upstream now allows it to private IPv4 ranges by default, so turning the fork's toggle off no longer blocks those addresses.
5. **Mobile list layout** moved to `packages/client-runtime/src/state/threadListLayout.ts`; the fork's blocking, sort, and usage-reset logic lives there now, which also gives it to mobile-nitro.
6. Fork migrations keep their own table, so upstream's 174-192 don't collide. Nothing was renumbered.

## Findings

- Raw NUL bytes in `UsageLimitSources.ts` and `usageAggregation.ts` made git treat them as binary and skip merging. They are `\u0000` escapes now.
- Type checking caught what conflict resolution missed: test fixtures without the fork's `LinkedThreadState` and `PendingQueuedThreads` layers, and limit-recovery fixtures without upstream's new `lineage`.
- Upstream's delegated-child resume test now restarts mid-resume and expects a second resume at once. The fork spaces automatic resumes 30 s apart (`ResetTriggerPacer`), so the test waits that long.
- **Pushing `master` deploys to the other desktop:** its hourly task (`scripts/update-t3-from-origin.ps1`) fast-forwards, builds, and relaunches. Hold the push while deploying should wait.
- `vp run` stops the remaining packages at the first failure. Run each package on its own to see them all.
- Playwright's headless shell 1248 had been pruned from the build host by another project's install. It is back (`PLAYWRIGHT_SKIP_BROWSER_GC=1`).
- Migrations 174-192 took 26 s on a full copy of the real database (10.4 GB, 4,423 threads). Expect the first start to take about that much longer.
- Boot on that copy: backend ready in 11 s, 9 s on the second start; threads open in 0.3-1.8 s.
- Testing on copied data: run the migrations, then `migrate-dev-db`'s prune in place, so no schedule, queued message, or resumable run can fire. Turn off worktree cleanup, provider updates, and auto-pull in the copied settings, because the copied threads point at real folders.
- With `APPDATA` isolated, `gh auth token` takes 10 s, so GitHub credential timeouts in a test instance's trace are noise.

## Progress

- [x] Conflicts resolved, `vp i` done, catalogs regenerated
- [x] Full check (format, lint, types), i18n, and knip clean
- [x] Tests, on the build host: web 610 browser and 368 unit files, server 8 shards, every package, mobile, mobile-nitro, desktop, relay. What still fails is listed in ISSUES.md, or needs something the build host lacks (`libsecret-1`; the Cursor SDK's sandbox)
- [x] Merge commit `520b62f3400`, plus the test-driven fixes after it
- [x] Local `master` fast-forwarded
- [x] Windows desktop build in the merge worktree (2027-01-01 1:32 PM PST)
- [x] Boot checks off-screen: empty data, then a copy of the real database; quit, restart, one real Claude turn
- [x] `check:changed` against `2a5c9491266` on the build host: every step passes except three test files listed in ISSUES.md
- [x] Pushed `master` (2027-01-01 2:07 PM PST). The other desktop updates itself the next time it is awake
- [x] This desktop relaunched on the merge 2027-01-01 3:53 PM PST, backend up at 4:00 PM (database migration 192)
- [x] Real machine names and private addresses replaced with examples in `ISSUES.md`, the plans, and tests (`2e4aa55702a`). History was left alone

## Things not to do

- Don't build in the main checkout while the app runs from it.
- Don't start a server against `~/.t3/userdata`, or a second idle watcher.
