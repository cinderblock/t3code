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

## Progress

- [x] Conflicts resolved, `vp i` done, catalogs regenerated
- [ ] `vp run check`, i18n, format, knip
- [ ] Tests
- [ ] Merge commit, `master` fast-forwarded, pushed
- [ ] Later, when asked: desktop build, boot check, relaunch

## Things not to do

- Don't build in the main checkout while the app runs from it.
- Don't start a server against `~/.t3/userdata`, or a second idle watcher.
