# Usage history and per-thread cost in Thread details

## Goal

The fork's usage history charts used to sit in a strip under the composer. Move them into the
right-hand **Thread details** card, inside upstream's "Usage limits" section, with a choice to
show the charts always or only on click. Then add the thread's own token use and estimated $
cost to the same card.

## Decisions already made (don't re-ask)

- **Location: Thread details card (right), not the left sidebar.** The first attempt
  (`b060c0b620`, sidebar footer panel) misread the request; the user corrected it 2026-11-06.
  That commit is unpushed but has other threads' commits on top, so it is undone by a new
  commit, not rewritten.
- **Charts sit with upstream's limit rows.** Rows stay as upstream draws them; the charts are
  the fork's `UsageHistoryChart`.
- **The always / on-click choice lives in the card's "Choose what to show" menu**, which the
  card's context menu and Settings → Appearance → Thread details share. No separate settings row.

## Plan / steps

1. [ ] Charts into Thread details (current step)
   - `ThreadDetailsUsage` gets `environmentId`; limit rows toggle the charts on click.
   - Client setting `threadDetailsUsageCharts: "on-click" | "always"` (renamed from the
     unpushed `sidebarUsageCharts`).
   - Radio group in `ThreadDetailsItemsMenuItems`; reset clears it too.
   - Remove `SidebarUsagePanel`, its sidebar mount, its Settings row and search entry.
   - Docs: `docs/user/usage.md` paragraph rewritten for the card.
2. [ ] Per-thread tokens and $ — design pending an explorer's report on where turn token usage
       and pricing live (`turnTokenUsage` on provider turns is not read by any client today).

## Findings / gotchas

- Hidden Browser-panel tabs paint no frames: CSS transitions stall at their start value and
  select popups never open. Verify with `transition: none` and set settings through the app's
  own module (`await import('/src/hooks/useSettings.ts')`) only to test.
- `vp run dev` in the main checkout (not a worktree) falls back to the ambient T3 home. Always
  pass `--home-dir <checkout>/.t3/<name>`.
- Copying `~/.t3/userdata/secrets` wholesale brings the real environment's identity keys
  (cloud-link, signing). Copy only provider credentials if needed. Claude subscription limits
  could not be read from the sandbox anyway.
- `TaskStop` on a backgrounded `vp run dev` left the server child alive once (pid 14008, it
  exited later on its own); check ports before restarting.

## Progress log

- [x] 2026-11-06 `b060c0b620` — panel in the left sidebar (wrong place, being moved).
- [ ] Charts in Thread details.
- [ ] Per-thread tokens and cost.

## Open questions for the user

(none yet)

## Things not to do

- Don't put this in the left sidebar.
- Don't rewrite `b060c0b620`; other threads' commits sit on top of it.
