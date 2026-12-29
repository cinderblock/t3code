# Threads with send-later messages count as in progress

**Superseded on web and desktop (2026-10-30):** idle threads with a send-later message now sit in
their own Scheduled section, and `sidebarScheduledMessagesWorking` became
`sidebarScheduledShelfEnabled`. See item 1 in `plans/queued-message-followups.md`. Mobile still
behaves as described here. The auto-settle section below still holds.

## Goal

User request (2026-10-27): an option that marks threads with queued (send-later) messages
as "in progress", without counting them as busy, so a pending message never holds off the
idle restart that applies a T3 Code update.

## Environment / context

- Send-later messages: the fork's queued-message feature. Server store
  `apps/server/src/queue/QueuedMessageService.ts`, outside the orchestration event source;
  contracts `packages/contracts/src/queuedMessage.ts`; client RPC atoms
  `packages/client-runtime/src/state/quota.ts` (`createUsageEnvironmentAtoms`); web
  `apps/web/src/state/quota.ts` `queuedMessagesAtom(environmentId)`. Mobile has none of this yet.
- Not to be confused with upstream's composer follow-up queue or mobile's offline outbox
  (`apps/mobile/src/state/use-thread-outbox.ts`, `queuedThreadKeys`).
- "In progress" in the sidebar = the **Working** section (beta, on by default), decided by
  `isThreadWorking` + `createInboxReturns().observe()` in
  `packages/client-runtime/src/state/threadInbox.ts`; web `Sidebar.tsx`
  `partitionSidebarThreads`, mobile `threadListV2.ts` / `useThreadListV2.ts`.
- Restart busy checks: `scripts/t3-busy.mjs` (used by `restart-t3-when-idle.ps1` and
  `start-t3.ps1 -WaitForIdle`) counts only projection runs in active states and pending
  runtime requests. `ProviderAutoUpdater` uses provider sessions. Neither reads sidebar
  placement or the queue store, so a client-side mark cannot block a restart.

## Decisions

- Client setting, per device like the Working section it extends: web `ClientSettings`
  `sidebarScheduledMessagesWorking`, mobile preference `scheduledMessagesWorking`.
  Default on (fork-only feature, the user asked for it).
- Placement only, plus a "Scheduled" row status so it is clear why the thread is there.
  No run, runtime state or server state is created.
- A pending approval, question, subagent request or guest request still sends the thread
  back to the active list. A failed or usage-limited run does not (an auto-queued message
  after a cap hit is the main case this exists for).
- Only `pending` queue rows count (not sending/sent/failed/cancelled).
- Snoozed, settled, pinned threads keep their sections.

## Plan

1. client-runtime: `observe(threads, isScheduled?)`, helper, tests.
2. contracts: client setting.
3. web: scheduled thread keys atom, Sidebar partition, row status, settings row.
4. mobile: queue subscription atoms, list placement, row status, settings row.
5. docs/user, checks, commit.

## Progress

- [x] client-runtime: `isThreadWorkingOrScheduled`, `observe(threads, isScheduled)`,
      `scheduledThreadKeys`; tests in `threadInbox.test.ts`
- [x] contracts: `ClientSettings.sidebarScheduledMessagesWorking` (default true)
- [x] web: `scheduledThreadKeysAtom` (subscribes only when the option and Working section are
      on), Sidebar partition, row status "Scheduled" (clock), settings row + search entry
- [x] mobile: `apps/mobile/src/state/scheduled-messages.ts` (own queue subscription, per-row
      boolean atom), list placement, row status, settings switch, preference
- [x] docs/user/thread-sidebar.md; typecheck contracts/client-runtime/web/mobile/desktop;
      focused tests; lint (only pre-existing errors); committed
- [ ] Not yet seen in a running client

## Gotchas

- `DesktopClientSettings.test.ts` "saves through a symlinked client settings file" fails on
  Windows regardless (already in ISSUES.md).
- `packages/contracts/src/settings.ts:269` `no-low-value-comments` predates this work.

## Auto-settle (done, user asked 2026-10-27)

- User: "threads with pending work shouldn't settle", sitting in Working (or a new
  "waiting" section). Kept Working; a separate section is still open as an idea.
- `apps/server/src/queue/PendingQueuedThreads.ts`: read-only service over
  `fork_queued_messages` (`pending` + `sending`). Deliberately NOT `QueuedMessageService`:
  building that starts its dispatcher, and its `claim` (UPDATE then re-read) is not safe
  across two dispatchers; a second instance's startup would also mark the first's in-flight
  sends failed.
- `ThreadSettlementService.sweep` drops those threads before both the inactivity and the
  pull-request paths, re-checks just before dispatching `thread.auto-settle`, and settles
  nothing if the queue can't be read. Server-wide rule, independent of the client option.
- A cancelled message frees the thread on the next one-minute full sweep.
- Tests: `ThreadSettlementService.test.ts` "never settles a thread holding a send-later
  message" (fails without the change, verified), `PendingQueuedThreads.test.ts` (SQL).
- Takes effect after the server restarts.

## Split into Scheduled and Held (user asked 2026-12-28)

- User: timed threads and threads held back "usually for quota reasons" must not share a section, and
  timed ones are "too easy to accidentally send manually".
- **Scheduled**: the message has its own send time (`at`). **Held**: every other trigger (pace, window
  reset, headroom, another thread), and a timed message that came due and is held for pace
  (`paceHeldSince`). A thread with both kinds is Held. Rule: `queuedMessageShelf` in client-runtime
  `state/quota.ts`.
- One setting still controls both (`sidebarScheduledShelfEnabled`, now "Scheduled and Held sections").
- **Send now** on a timed message asks first (**Keep scheduled** / **Send early**). Nothing sits where
  the first click landed, so a double click does nothing. Checked in the real app with a throwaway scenario.
- Mobile has neither section (threads stay in Working); its row label reads Scheduled or Held.
- Not covered: over-pace sends from the official mobile app. See `ISSUES.md`.
- Scheduled lists send-later messages only. Threads with an upcoming scheduled task stay out of it (user said no, 2026-12-28).

### Why agents use send-later instead of T3's scheduled tasks for one-off checks

- `t3_send_later` (2026-10-30) is the tool described for "once"; `schedule_task` is for repeating work.
- One-time scheduled tasks do clean up: since upstream `17c142588b0` (2026-11-17) a task deletes itself
  after its turn completes. Older finished ones, and ones whose run failed, stay in Settings.
- Send-later waits for usage pace, merges late messages into one turn, keeps the thread from
  auto-settling, and shows in the thread. A scheduled task's run skips the pace gate (`Orchestrator.ts`,
  `queuesBehindPaceHeld`), and its thread doesn't appear in Scheduled.
