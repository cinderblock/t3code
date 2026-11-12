# Sidebar: hide a project, and tidy the host and label filter rows

## Goal

Requested 2026-11-11. Two asks:

1. **Project picker can exclude.** Today the project picker (funnel button next to sidebar
   search) can show one project, or several with Shift-click, but cannot hide one project and
   keep the rest.
2. **Clean up the look of the host row and the label (focus) row** below the sidebar header.
   They stay two rows; restyle them lighter (smaller chips, no heavy background, consistent
   counts and badges).

## Environment / context

- Worktree `C:\Users\camer\.t3\worktrees\t3code\feature-project-exclude-filter`, branch
  `feature/project-exclude-filter`, from `master` at `f9e696223c`.
- Picker: the `Combobox` in `apps/web/src/components/Sidebar.tsx` (search `projectScope=`).
  Include list persisted as `sidebarProjectScopeKeys` in `apps/web/src/uiStateStore.ts`.
- Scope flows everywhere as `scopedProjectKeys: ReadonlySet<string> | null` (an include set of
  `environmentId:projectId` keys): list partition, drafts, route reveal, host counts, older
  settled shelf, search.
- Host row: inline in `Sidebar.tsx` after `SidebarThreadHeader`. Label row:
  `apps/web/src/components/sidebar/SidebarFocusBar.tsx`. Both use `Toggle variant="segmented"`
  in a `bg-sidebar-control-surface` box.
- Related plans: `plans/sidebar-host-filter.md`, `plans/project-labels-focus.md`.

## Decisions already made (don't re-ask)

- (2026-11-11) The exclude ask is about the **project picker**, not the label row.
- (2026-11-11) Visual cleanup: **keep two rows, restyle**. Not merged, not moved into a menu.
- Hidden projects persist as a hide-list of project group keys,
  `sidebarHiddenProjectScopeKeys`, per browser/device like the host filter.
- The list shows (included projects, or all) minus hidden. A project is never both included
  and hidden: including one unhides it, hiding one drops it from the include list.
- **All projects** resets both lists, like the host row's **All**.
- Implementation: when anything is hidden, the existing `scopedProjectKeys` include set is
  derived as every project's keys minus hidden ones, so every consumer honors it unchanged.
- Opening a thread in a hidden project (history, palette, link) widens the scope as it does
  for an include scope today: both lists clear.

## Plan / steps

1. [x] Store: `sidebarHiddenProjectScopeKeys`, reducers, tests.
2. [x] Sidebar: derive scope, hide button per menu row (eye), Alt-click / Alt+Enter, trigger
       shows an amber eye-off, thread context-menu "Hide <project>", empty state with count.
3. [x] Restyle: new `Toggle` variant/size `chip`; shared `sidebar/SidebarFilterRow.tsx`
       (leading icon, chips, trailing status). Host row uses a server icon, label row a tag.
4. [x] Docs: `docs/user/thread-sidebar.md` "Filter the list".
5. [x] Checks on changed files: format, lint, knip (pre-commit), web typecheck, store and
       menu tests (28 pass). Browser pass done (see findings).
6. [x] Committed `4dde46b5c1` (hide projects) and `72963137bf` (restyle), merged into
       `master` as `d261c6090c` (2026-11-11 ~10:15 PM PST).
7. [ ] Relaunch the live app from `master` to pick it up (user's call).

## Findings / gotchas

- Browser pass (2026-11-11 ~9:30 PM PST) on the worktree dev server, seeded with
  `vp run migrate-dev-db`, labels `work`/`personal` added in Thread details:
  Alt-click on Pandora hid its two threads, kept the picker open, struck the row through
  with a persistent eye-off, and put an amber eye on the picker button; **All projects**
  cleared it. Light and dark chips both read well.
- The seed has one environment, so the host row was not seen live. It uses the same
  `SidebarFilterRow` and chip toggle as the label row, which was.
- Status beside the chips (own column) forced chips to wrap at 239px sidebar width; status
  in the wrapping flow with `ml-auto` keeps the chips on one line and only the status wraps.
- `vp run check:changed` diffs against upstream `main`, so on this fork it lints the whole fork
  diff, fails on existing comment-length and effect rules in unrelated files, and times out
  its test step at 900 s. Check only the files you changed instead.
- `git worktree remove` unregistered the worktree but could not delete its folder
  (`Invalid argument`), likely a file still held by the dev server's leftover children.
  `C:\Users\camer\.t3\worktrees\t3code\feature-project-exclude-filter` is safe to delete
  once nothing holds it.
- `preview_act` click coordinates did not land on combobox options in a hidden tab;
  dispatching a `MouseEvent('click', {altKey:true})` on the option works.

## Progress log

- [x] Hide projects in the picker, with tests
- [x] Restyled host and label rows
- [x] Docs
- [x] Merged into `master`
- [ ] Live app relaunched (waiting on the user)

## Open questions for the user

1. Relaunch the live app now to pick this up? Recommendation: yes, through
   `scripts/restart-t3-when-idle.ps1`, so it waits until every thread is idle.

## Things not to do

- Don't touch mobile (user does not use it).
- Don't run repo-wide checks.
- Don't add `title=` tooltips in new code.
- Don't start a server against `~/.t3/userdata`.
