# Merge upstream/main into master — 2026-12-21

## Goal

Merge latest `upstream/main` (`11a46f02b56`, 2026-12-21) into the fork's `master` (`0fe052f778b`),
verify, push, and get Noook and Quasar running it once they are idle.

Predecessor: [`merge-upstream-main-2026-12-17.md`](./merge-upstream-main-2026-12-17.md) (its
Findings apply: lockfile, i18n scripts, Windows-only failures).

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-12-21`, branch
  `merge/upstream-2026-12-21`. 506 upstream commits; 67 conflicting files (22 i18n catalogs).
- Typecheck, lint and tests run on sentinel (`rbuild`); build and boot stay on Noook.

## Decisions

1. **One host filter.** Upstream shipped its own environment filter in the project menu. It and
   the fork's host row now share upstream's `sidebarExcludedEnvironmentIds`; the fork's
   `sidebarHiddenEnvironmentIds` is read once to carry the old choice over. Hidden hosts that are
   missing from the catalog stay hidden until "All".
2. `keybindings.ts` is upstream's, plus one late default for the fork's `rightPanel.close`.
3. Auto-resume keeps both: the fork's early lift and upstream's 2/5/15 minute retries.

## Findings

- The fork's `sidebarHiddenProjectScopeKeys` was missing from upstream's new `pendingPreferences`
  merge in `uiStateStore.ts`, so a hidden project would not have been saved. Added.

## Progress

- [x] Conflicts resolved, `vp i` done
- [ ] i18n generate and check, `vp fmt`, `vp run check`, focused tests, context budget
- [ ] Merge commit, desktop build, boot check
- [ ] Fast-forward `master`, `check:changed`, push
- [ ] Noook idle watcher; Quasar picks up the push
- [ ] Remove the worktree and its sentinel checkout

## Things not to do

- Don't build in the main checkout while the app runs from it.
- Don't start a server against `~/.t3/userdata`, or a second idle watcher.
