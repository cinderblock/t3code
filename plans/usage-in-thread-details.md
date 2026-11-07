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

1. [x] Charts into Thread details — `0f563ac77c`
   - `ThreadDetailsUsage` gets `environmentId`; limit rows toggle the charts on click.
   - Client setting `threadDetailsUsageCharts: "on-click" | "always"` (renamed from the
     unpushed `sidebarUsageCharts`).
   - Radio group in `ThreadDetailsItemsMenuItems`; reset clears it too.
   - Remove `SidebarUsagePanel`, its sidebar mount, its Settings row and search entry.
   - Docs: `docs/user/usage.md` paragraph rewritten for the card.
2. [x] Per-thread tokens and $ — server RPC `usage.getThreadUsage`, card section "Thread tokens and cost" (default on)
   - Server: one RPC, `threadUsage(threadId)`. It reads the thread's provider turns from
     `orchestration_v2_projection_provider_turns` (payload `turnTokenUsage`), groups by model
     (`models[0]`, else the thread's selected model), and prices each group with
     `usagePricing.priceUsage` through `UsageService`'s rate table, overrides and aliases.
   - Server-side because the client's thread snapshot can be bounded, and rates never reach
     clients.
   - Totals: input (incl. cache read/write), cached, cache-creation, output, reasoning,
     `otherUsage` (subagents/compaction, no model; reported separately, not priced), and status
     `partial` when any turn is partial/unavailable. Skip `localCommand` turns.
   - Client: a "Thread usage" section in the card, refetched when the thread's completed-turn
     count changes. New Thread details item (default off, like Usage limits).

## Findings / gotchas

- `ClaudeReplayFixtures.integration.test.ts` has 2 known failures ("must stream its output"),
  already logged in `ISSUES.md`; they are unrelated to usage.

- Explorer report (2026-11-06): `turnTokenUsage` is filled by Claude, Codex, OpenCode, ACP and
  Muse adapters; `ThreadTokenUsageSnapshot.cost` only by ACP; nothing server-side sets
  `totalProcessedTokens`. Pricing: `apps/server/src/usage/UsageService.ts` (LiteLLM rates,
  24h TTL) and pure `usage/usagePricing.ts` (`priceUsage`, `lookupRate`). Forks copy no
  provider turns, so per-thread sums don't double count. Codex subagent child threads hold
  their own turns.

- Hidden Browser-panel tabs paint no frames: CSS transitions stall at their start value and
  select popups never open. Verify with `transition: none` and set settings through the app's
  own module (`await import('/src/hooks/useSettings.ts')`) only to test.
- `vp run dev` in the main checkout (not a worktree) falls back to the ambient T3 home. Always
  pass `--home-dir <checkout>/.t3/<name>`.
- Copying `~/.t3/userdata/secrets` wholesale brings the real environment's identity keys
  (cloud-link, signing). Copy only provider credentials if needed. Claude subscription limits
  could not be read from the sandbox anyway.
- Claude turns do not report `models`, so the model comes from the run's selection; Claude's
  `fastMode` maps to the "fast" price tier the same way the Usage page's transcripts do.
- The shared pace line is a grid item overlapping the group's rows. Rows need both `gridRow`
  and `gridColumn: 1 / -1` set explicitly; with only the row set, auto-placement avoids the
  line's cells and squeezes each row into the last column.
- The sandbox thread with Weekly/Fable rows: `/7b51a9cf-d0ad-4619-aec8-8757beb3d7aa/mcp%3Aa1559714-668d-45c2-ae70-005ba7423a0e`.
- `TaskStop` on a backgrounded `vp run dev` left the server child alive once (pid 14008, it
  exited later on its own); check ports before restarting.

## Progress log

- [x] 2026-11-06 `b060c0b620` — panel in the left sidebar (wrong place, being moved).
- [x] Charts in Thread details (`0f563ac77c`).
- [x] Per-thread tokens and cost: `ThreadUsage` service + `UsageService.priceRecords`; query refetches when
      the thread's latest run changes state. SQL checked read-only on the live DB: 135-turn
      thread in 35 ms, every turn matched its run selection.
- [x] Live check in a dev client seeded with `migrate-dev-db --base-dir .t3/thread-usage-test`:
      135-turn Opus thread shows Cost $82.71, Tokens 289M in · 472K out; limit rows toggle the
      weekly chart (2 series drawn at 279px card width); "Always shown" removes the toggles and
      keeps the charts open.

- [x] 2026-11-06 user feedback: weekly and model-scoped rows (Weekly, Fable) are one toggle
      with one chart; the 5-hour rows toggle their own chart. Model-scoped rows show just the
      model ("Fable"); the tooltip keeps "Weekly · Fable". Checked live: one button over both
      rows, bars 142px and aligned. No 5-hour window was reported in the sandbox, so that
      group's toggle is untested live.

- [x] 2026-11-06 user answer: subagents without their own T3 thread count in the parent.
      Live DB check: Claude `provider_native` subagents (285) get a child thread row but no
      provider turns or usage; their work is only in the parent turn's `otherUsage`.
      `app_owned` (T3-delegated, 143) children carry their own usage, so they stay separate.
      Claude's `modelUsage` ledger now keeps cache splits per model, and `otherUsage.models`
      records the per-model growth minus the main agent's own result (root model must be
      unique, else no split). `ThreadUsage` prices those under each model, at the turn's speed
      for the main model and standard otherwise. Older turns without the split are counted in
      the Tokens total, unpriced, and make the Cost a "≥" floor.

- [x] 2026-11-06 user: still saw "Weekly · Fable". Cause: the running app was built at
      4:24 PM PST (00:24Z) from `4826fef2f7`, before `a9f250eae3`. Code was right; needs a rebuild.
- [x] Limit rows mark even pace again (`60ad8bc8ae`): a tick at the share of the window's time
      left (`paceRemainingPercent`), as the old composer strip had. Claude weekly windows report
      a 7-day length; a window without `resetsAt` gets no tick.
- [x] 2026-11-07 user: Weekly and Fable share the week, so one pace line runs through both bars
      when their ticks are within 1 point; otherwise each row keeps its own tick. Checked live
      (sandbox, Weekly 81% / Fable 100%, line at 79%) in both on-click and always-shown modes.
- [ ] Relaunch on a build with these, after the upstream merge
      (`plans/merge-upstream-main-2026-11-06.md`), via the idle restart watcher.

## Open questions for the user

None.

## Things not to do

- Don't put this in the left sidebar.
- Don't rewrite `b060c0b620`; other threads' commits sit on top of it.
