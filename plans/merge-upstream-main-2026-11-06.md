# Merge upstream/main into master — 2026-11-06

## Goal

Bring `master` up to date with `upstream/main` tip `257e4073c1` (fetched 2026-11-06 evening
PST): 251 commits since the 11-04 merge (upstream `67eebaca23`). Asked by the user alongside
the Thread details usage work (`plans/usage-in-thread-details.md`); one idle restart picks up both.

Predecessor: [`merge-upstream-main-2026-11-04.md`](./merge-upstream-main-2026-11-04.md) — read
its Findings and Things not to do.

## Environment / context

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-11-06`, branch
  `merge/upstream-2026-11-06`, from `master` = `60ad8bc8ae`.
- Shared checkout stays on `master` until the fast-forward. Use the worktree's own
  `node_modules/.bin/vp`.

## Decisions already made (don't re-ask)

- Merge, not rebase; dedicated worktree; `master` moves only once verified.
- Telemetry stays off for this fork.
- Push to origin only when the user says.

## Conflicts (20 files)

Resolved by three agents (web chat; settings/contracts/docs/mobile; server/client-runtime), lead
fixed follow-ups.

- web `ChatView.tsx`: upstream's wrapped composer block (`/clear` `onFreshSession`, dictation)
  plus fork `onQueueDraft`; fork queue panel, git graph, `environmentId` in `usage` kept.
- web `ChatComposer.tsx`: fork `ComposerAttachInput` + upstream live dictation preview.
- web `UsageLimitRecoveryBanner.tsx` / mobile `UsageLimitRecoveryCard.tsx`: upstream's rewritten
  notice ("Resumes …", `InlineButton`, ChatGPT actions) + fork early-lift ("reset early",
  "Resume now", no snooze once lifted).
- web `useComposerSend.ts`, `composer-logic.ts`: upstream moved `parseSideChatCommand` to
  `@t3tools/shared/composerTrigger` and added `/clear`; fork local-command routing and
  `next-waiting` kept. Lead: `useQueuedMessageComposer.ts` (clean merge) re-pointed at the shared
  import, and refuses to queue `/clear` like other local commands.
- keybindings (contracts + settings logic): fork send-and-next / next-waiting / settle-and-next
  - upstream `composer.dictation`.
- `LabsSettingsPanel.tsx`: both rows sets; fork plain-http descriptions cut under upstream's new
  200-char `max-settings-description-length` rule.
- contracts `settings.ts`: fork `ThreadDetailsUsageCharts` next to upstream `ToolCallVisibility`;
  all fork settings present, no keys renamed.
- docs `telemetry.md`: upstream's relay-diagnostics structure, fork's off-by-default opt-out
  wording. Its web-app tracing paragraph only applies to builds with `VITE_RELAY_OTLP_TRACES_URL`,
  which the fork's builds don't set. `thread-sidebar.md`: trivial.
- mobile `SettingsServerControlsRouteScreen.tsx`: upstream AppBar refactor + fork "Update
  providers automatically" row.
- server `auth/http.test.ts`: both new tests kept.
- server `Orchestrator.ts`: upstream no longer counts pending user-input against snooze; fork
  block/snooze message now "has a pending approval and cannot be ${parkedAs}". Blocking a
  thread with a pending question is now allowed, matching upstream's snooze rule.
- server `agentContextBudget.json`: measured; MCP tool list 49,917 bytes with fork tools.
- client-runtime `supervisor.ts`: upstream quick first-loss retry (~250 ms) + fork held-connection
  back-down and diagnostics. `session.ts`: fork ping-timeout diagnostic + upstream skip of
  non-Request writes after disconnect. `shell.ts`: fork diagnostics + upstream
  `receivedAuthoritativeSnapshot`. `threadSnoozed.test.ts`: imports only.

## Progress log

- [x] Worktree + merge (20 conflicts); `vp i` done (5.5 min)
- [x] Conflicts resolved
- [x] Typecheck: contracts, shared, client-runtime, server (package `t3`), web, desktop, mobile.
      Only error left is the known `UsageLimitRecoveryWorker.test.ts` `new Date()` (ISSUES.md).
- [x] Tests beside conflicted files: server 32 + 221, client-runtime 119, contracts 35, web 149,
      mobile 10, Claude replay fixtures 36/38 (the 2 known streaming failures in ISSUES.md).
- [x] Merge commit `8c302f82dd`, then `dc51d44957` (fork type fix); `master` fast-forwarded
      2026-11-06 ~11:30 PM PST.
- [x] Idle restart watcher started 2026-11-06 11:33 PM PST (07:33Z), pid 14976, via WMI; log
      `C:\temp\t3runs\restart-when-idle.log`. Waits for every thread to go idle.

## Findings / gotchas

- **The server package is `t3`, not `@t3tools/server`.** `vp run --filter @t3tools/server
  typecheck` matches nothing and prints no error, so a grep for `error TS` looks clean. That hid
  a type error in `005035896f` (`steeredLedgerUsage` missing `byModel`), fixed in `dc51d44957`.
- Upstream added lint rule `t3code/max-settings-description-length` (200 chars). Fork
  descriptions over it: Labs plain-http rows, Scheduled section, preview external links. Trimmed.
- Upstream's quick retry after a lost session collided with the fork's guard against
  connect/drop loops (`supervisor.test.ts` "short-lived connection"). Resolved: quick retry only
  after a session that held `PRODUCTIVE_CONNECTION_MS` (5 s); upstream's test now holds 5 s first.
- Auto-merge put the fork's mobile plain-http rows inside upstream's new `ToolCallVisibilitySection`;
  only the mobile typecheck caught it.

## Things not to do

- Don't rebase master onto upstream.
- Don't start a server from the worktree against `~/.t3/userdata`.
