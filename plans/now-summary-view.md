# "Now": a phone-first summary of what needs the user

## Goal

Requested 2026-11-10. A web page the user can open on a phone while out, which shows at a glance
what is happening: what waits on them, what finished, what is running, grouped by project
label. It starts read-only. Then the easy responses go inline: approve or deny, and answering an
agent's question.

## Environment / context

- Worktree `C:\Users\camer\.t3\worktrees\t3code\feature-now-summary`, branch
  `feature/now-summary`, from local `master` at `a02385b17a`.
- Worktree setup needs `T3CODE_PROJECT_ROOT=C:/Users/camer/git/t3code` when run by hand
  (`node scripts/setup-worktree.ts`); without it, it fails at once.
- Use this worktree's own `node_modules/.bin/vp`.
- Existing building blocks:
  - Thread shells (`EnvironmentThreadShell`, `packages/client-runtime/src/state/models.ts`)
    carry `hasPendingApprovals`, `hasPendingUserInput`, `pendingUserInputAt`,
    `pendingSubagentRequest`, `pendingGuestMessageCount`, `hasActionableProposedPlan`,
    `runtime`, `latestRun`, `lastVisitedAt`, `priority`, `tags`, `blockedOn`, `snoozedUntil`.
    `useVisibleThreadShells()` / `useQuietThreadShells()` in `apps/web/src/state/entities.ts`.
  - Status rules: `resolveSidebarThreadStatus`, `resolveThreadWaitTier`,
    `hasUnseenCompletion`, `resolveThreadLastVisitedAt` in
    `apps/web/src/components/Sidebar.logic.ts`. Wake and block helpers in
    `client-runtime/state/threadSettled.ts`. `isThreadWorking` in `threadInbox.ts`.
  - Labels: a thread's own `tags` replace its project's `labels`
    (`client-runtime/state/threadFocus.ts`, `makeFocusMembership`).
  - Inline approvals already exist for child threads:
    `apps/web/src/components/chat/ChildThreadApprovals.tsx`. It subscribes to the thread
    detail only for threads whose shell says `hasPendingApprovals`, through
    `environmentThreadDetails.pendingRequestsAtom(ref)`, and answers with
    `threadEnvironment.respondToApproval`.
  - Questions: `threadEnvironment.respondToUserInput` / `dismissUserInput`; answer helpers in
    `client-runtime/state/pending-user-input` (`buildPendingUserInputAnswers`,
    `togglePendingUserInputOptionSelection`, `setPendingUserInputCustomAnswer`).
  - Full-page routes under the `_chat` layout to copy: `_chat.usage.tsx`,
    `_chat.pull-requests.tsx`. Entry points: `SidebarChrome.tsx` utility menu,
    `CommandPalette.tsx`, `shortcuts/commandPaletteCommands.ts`, `sidebar/mainAppLocation.ts`.

## Decisions already made (don't re-ask)

1. **Web only.** The user runs the official native app release, so no mobile work.
2. **Read-only first, then easy inline responses**: approve or deny, and answering questions.
3. **Grouping is project labels** (with thread labels overriding, as focus does). No new
   categories.
4. Summary logic lives in **`apps/web`**, not `client-runtime`. The status rules it reuses are
   in web's `Sidebar.logic.ts`, mobile is out of scope, and moving upstream code would add
   merge conflicts to this fork for no user benefit.
5. Detail subscriptions only for threads that wait on the user (the `ChildThreadApprovals`
   pattern), so the page adds no stream load for the rest.

## Plan / steps

1. [x] **Summary logic** (`apps/web/src/components/now/nowSummary.logic.ts` + test): sections
       Needs you, New since you looked (done, failed, usage limit, woke), Working, Waiting on
       other threads, Snoozed; label chips with counts; ordering (priority, then longest wait).
2. [x] **Route `/now`** (`routes/_chat.now.tsx`, `components/now/NowPage.tsx`), phone-first,
       `?label=` filter.
3. [x] **Entry points**: sidebar utility menu (Inbox icon), command palette "Open Now",
       `/now` counts as a sidebar utility page (sidebar shows Back). No keybinding: it needs a
       contracts change and does nothing on a phone; the palette covers desktop.
4. [x] **Inline approvals** on Needs you rows: reuses `ChildApproval` (now exported, with a
       `heading` prop), for the thread's own approvals and its subagents'.
5. [x] **Inline questions** (`components/now/NowThreadRequests.tsx`): options as toggles, a
       custom answer box, Send answer, Dismiss when dismissible.
6. [ ] **Browser pass at phone width** with Replay threads. ← current step, blocked (see
       Findings). Then a short user-docs section.

## Findings / gotchas

- `vp run check:changed` with no argument picks the closest remote main, which on this fork is
  upstream `main`, hundreds of commits back, so it "runs everything". Pass the base:
  `vp run check:changed master`. Stopping a run with the task tool leaves knip and vp children
  running; kill the `vp run check:changed` process tree by its PID.
- `check:changed master` results (2026-11-10 ~4:20 PM PST): format and lint fixed; knip and the
  React-compiler check pass. Two failures are from `master`, not this branch: the known
  `UsageLimitRecoveryWorker.test.ts` `new Date()` typecheck error, and `AgentContextBudget.test.ts`
  (MCP tool list 50315 bytes vs a 49917 budget), logged in `ISSUES.md` as `14dd5b74b2` on master.
- The test fixture (`makeThreadFixture`) leaves a finished run's runtime `idle`, which means
  "parked, still working". The summary tests give finished runs a `completed` runtime.
- `useNowMinute()` returns a UTC ISO string cut to minutes with no zone, so `Date.parse` would
  read it as local time; the page appends `:00.000Z`.
- Route tree: `routeTree.gen.ts` is committed. Regenerate without starting Vite with
  `@tanstack/router-generator` (`Generator` + `getConfig({ autoCodeSplitting: true }, apps/web)`).
- The dev seed is skipped (live DB over 500 MiB). Test data: projects `work-api` and `garden`
  (scratchpad folders) and Replay threads (`approval`, `question`, `showcase` scenarios) made with
  `node apps/server/src/bin.ts thread start --base-dir .t3 --provider devReplay --model <scenario>`.
- Browser pass blocked (2026-11-10 ~4:25 PM PST): the dev server logged 500+ event-loop stalls
  (worst 23 s) while another thread's typecheck held ~4 cores, and then every Browser-panel call
  (`preview_evaluate`, `preview_snapshot`, even `preview_status`) timed out at 15 s, on `/now`
  and on `/settings/about` alike, so it is not the new page. The first pairing attempt was cut off
  by navigating to `/now` too early; the second `/pair` reload never came back.

## Progress log

- [x] Scoping, codebase survey (2026-11-10)
- [x] Steps 1–5: unit tests pass (4), web typecheck passes, format and lint clean
- [x] Merged into `master` as `677cf5af91` (2026-11-10 ~4:46 PM PST (00:46Z)); worktree dev server
      stopped.
- [x] Idle restart watcher started 2026-11-10 4:47 PM PST (00:47Z), pid 53336, via WMI; log
      `C:	emp	3runs
  estart-when-idle.log`. It waits for every thread to go idle, then
      rebuilds `master` and relaunches the app.
- [ ] Step 6: check `/now` in the relaunched app (phone width), then user docs

## Open questions for the user

1. Should a phone-width visit to the app's start page open `/now` by default? Recommendation:
   yes, behind the user's own setting, after the page exists.
2. More inline actions beyond approve and answer: settle ("done"), snooze, quick reply to a
   finished thread? Recommendation: settle and quick reply, after step 5.

## Things not to do

- Don't touch the main checkout at `C:\Users\camer\git\t3code`; other threads work there.
- Don't run repo-wide checks (`vp check`, `vp run -r test`).
- Don't start a server against `~/.t3/userdata`.
