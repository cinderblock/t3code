# Priority and labels on a draft thread

## Goal

Requested 2026-12-07. In the draft "New thread" view (thread not yet sent), the user must be able
to set the thread's priority and labels before the first message.

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\t3code\feature-draft-thread-organize`, branch
  `feature/draft-thread-organize`, from `master` at `e9e8770d40`.
- Install: the repo-local `vp` (first on PATH) fails with "No usable pnpm was found on PATH" in a
  fresh worktree, and `~/.vite-plus/package_manager/pnpm/12.14.0/pnpm/bin` is empty. Use the
  global launcher: `CI=true ~/.vite-plus/bin/vp.exe i`.

## Decisions

1. Priority and labels are set **atomically at creation**: optional `priority` and `tags` on the
   `thread.create` command, the launch RPC input (`OrchestrationV2ThreadLaunchInput`), and
   `ThreadLaunchInput`. `thread.created` already carries the whole thread, so projection needs no
   change. Not a client follow-up `thread.priority.set` after launch: that would flash the thread
   in the wrong inbox group and the usage-pace hold at launch would ignore the priority.
2. The draft session (`composerDraftStore`) stores `priority` and `tags`, persisted like the other
   draft fields.
3. The Thread details **Organize** section shows on drafts: Priority and Thread labels edit the
   draft; Project labels edit the project as now. "Blocked on" stays hidden for drafts (needs a
   thread id on the server).
4. Older servers silently drop unknown launch fields, so a new `threadLaunchOrganize` capability
   gates the draft's Priority and Thread-label rows (repo pattern, like `projectLabels`).
5. Multi-model fan-out from a draft gives every started thread the draft's priority and labels.

## Plan

1. [x] Contracts: `thread.create` + launch input get optional `priority`, `tags` (`ThreadTags`, max 32).
2. [x] Server: ws.ts passthrough, ThreadLaunchService → thread.create, decider sets them (0 and
       empty dropped, tags deduped); usage-pace hold uses the launch priority for a new thread.
3. [x] Client runtime: `StartThreadBootstrap.createThread` carries them into the launch request.
4. [x] Web draft store: `organize` field, `setDraftThreadOrganize`, persistence, equality.
5. [x] Web: Organize section for drafts; `useComposerSend` and `useMultipleModelSend` pass them.
6. [x] Tests: server create case, draft-store round trip. Typecheck clean.
7. [x] `check:changed`: typecheck, lint, i18n, react compiler pass; format fixed. Knip
       (`isCiEnvironment`, from the 12-06 merge) and "unused patches" (no pnpm on PATH) fail on the
       base too; the 217-file test run timed out, so affected suites ran directly. Four
       `ThreadLaunchService.test.ts` Windows failures are unrelated (logged in `ISSUES.md`).
8. [x] Browser pass 2026-12-07 ~12:45 PM PST: draft Organize set High + `work`, sent with Replay;
       the thread shows the High arrow, the `work` focus chip, and High + `work` in Organize.
9. [x] Committed `97db136efa`; merged into local `master`.
10. [x] Pushed `master` to `origin` 2026-12-07 ~1:10 PM PST (`36ee9cebf8`); no push-triggered CI.
11. [x] Idle-relaunch watcher started (pid 55392, 1:08 PM PST).

## Findings / gotchas

- Draft hydration runs through the field-by-field normalizer in `composerDraftStore.ts` (the
  `candidateDraftThread` loop), not only `toHydratedDraftThreadState`: a new persisted field needs
  both, or it is dropped on reload. The round-trip test caught this.
- Mobile: not done; the user does not use the mobile app (decision in `project-labels-focus.md`).

## Things not to do

- Don't touch the main checkout at `C:\Users\camer\git\t3code`; other threads work there.
- Don't run repo-wide checks.
- Don't start a server against `~/.t3/userdata`.
