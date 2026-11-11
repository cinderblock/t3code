# Warn before quitting while threads are working

## Goal

Closing or quitting the desktop app (window close, menu Quit, Alt+F4, Ctrl+Q, OS shutdown on
Windows) while a thread is actively working must not silently kill that work. Show a warning that
lists the active threads by title and offers **Keep open** or **Quit anyway**. Quit anyway uses
the existing clean shutdown, not a hard kill. With no active threads, quit gracefully with no
dialog. If every active thread finishes while the warning is up, dismiss it and quit on its own;
the list updates live while the warning is shown.

Source: Cameron's idea-du-jour capture (re-sent after an idj outage), 2026-11-10.

## Environment / context

- Repo `C:\Users\camer\git\t3code`, branch `master`, shared working tree (other threads active).
  Local master is about 296 commits ahead of `origin/master`; never push from here.
- Quit today: `apps/desktop/src/app/DesktopLifecycle.ts` `handleBeforeQuit` cancels the first
  `before-quit`, flushes bounds, destroys windows, requests `DesktopShutdown`, waits, then quits
  again with phase `allowed`. `DesktopApp.ts` finalizer stops every pool backend with
  `BACKEND_QUIT_STOP_TIMEOUT` (SIGTERM, 5 s grace, then kill).
- Backend SIGTERM releases provider sessions with reason `server_shutdown`; runs are interrupted
  and the server has restart continuation (`restartContinuationOfRunId`) on the next start.
  Pending approvals on live sessions are released on shutdown; user-input questions survive
  reconciliation (`ProviderSessionManager.ts` ~line 703).
- Windows: window close → `window-all-closed` → `app.quit` → `before-quit`. Ctrl+W no longer
  closes the window (see `plans/ctrl-w-should-not-quit-app.md`).
- Electron 44.10.1. `BrowserWindow` `query-session-end` (win32) can `preventDefault()` to block
  OS shutdown; the handler is synchronous.
- Precedent for renderer→main push: notification badge (`ThreadNotificationCoordinator.tsx` →
  `desktopBridge.setNotificationBadge` → `apps/desktop/src/ipc/methods/notificationBadge.ts`).
  Precedent for main→renderer overlay: `QuitHoldOverlay.tsx` via `onQuitShortcut`.

## Decisions already made (don't re-ask)

- **Scheduled tasks don't count as active** (Cameron, 2026-11-10): a thread whose current run
  was started by a scheduled task neither triggers the warning nor holds the close.
- Background tasks and delegated child threads count as active (from the original request).
- Waiting on the user (pending approval / user-input question) does not count (original request
  said "probably don't"; see open question 1 for the approval caveat).
- Only threads on environments this desktop process hosts (primary local backend and WSL
  backends) count. Remote environments keep running when the app quits.

## Design (current)

1. **Server truth:** new read RPC `orchestration.listActiveWork` returns the threads whose work
   dies with the server: an active run (`preparing`/`starting`/`running`) with no pending user
   request, or pending background tasks; excluding threads whose active run's user message
   carries a `scheduledTaskId`. Server needed because the shell does not carry the scheduled bit.
2. **Renderer coordinator** (desktop only, mounted once): watches local-environment shells,
   computes a cheap candidate signature, and on change calls `listActiveWork` on each local env
   and pushes the result to main via a new IPC `setActiveWork`. Empty candidates → push empty
   without an RPC.
3. **Main gate:** main caches the latest active-work list. `before-quit` (phase `running`) with
   a non-empty list → cancel, show the warning in the renderer; Keep open → back to running;
   Quit anyway or list becomes empty → existing graceful shutdown. Last-window `close` on
   non-macOS routes through the same gate. `query-session-end` blocks OS shutdown only when the
   list is non-empty.
4. **Dialog** is a renderer dialog driven by IPC, reading the same live list.

## Findings / gotchas

- `vp run check:changed` "runs everything" whenever any `plans/*.md` is changed or untracked,
  including other threads' plans. Run format, lint, typecheck and tests on the touched files and
  packages instead.
- Desktop dev runs a bundled server, so the `Replay (dev)` provider is not seeded there. For a
  free, never-ending turn, the mock ACP agent (`apps/server/scripts/acp-mock-agent.ts`) honours
  `T3_ACP_HANG_PROMPT_FOREVER=1`.
- Not gated on purpose: updater `quitAndInstall` (its own confirm already warns) and
  `DesktopLifecycle.relaunch`. A SIGINT/SIGTERM settles an open dialog as quit.

- `isThreadWorking` (client-runtime `threadInbox.ts`) already excludes pending approvals/input
  but does not look at `pendingBackgroundTasks`, and cannot see scheduled-task runs.
- `ProjectionStore.getRunMessage(threadId, runId)` gives the run's user message, which carries
  `scheduledTaskId`. `listActiveShellIndex()` gives `mayBeLive` per thread to keep the scan cheap.
- Shells are built in two places in `ProjectionStore.ts` (projection and SQL row); adding a shell
  field would touch both plus a migration. Avoided for that reason.

## Progress log

- [x] Read quit path, backend stop, server shutdown semantics
- [x] Server: `listActiveWork` (contracts, `ThreadManagementService`, ws handler, auth scope,
      instrumentation, test). Follows restart/usage-limit continuations back to the original run
      when checking for a scheduled task.
- [x] Desktop: `DesktopQuitGuard` service, IPC `setActiveWork` / `resolveQuitConfirm`,
      `desktop:quit-confirm` event, lifecycle gate (phase `confirming`), main-window `close`
      intercept (non-macOS), `query-session-end` / `session-end` (win32)
- [x] Web: `apps/web/src/quitGuard.ts` coordinator + `QuitConfirmDialog`; client-runtime
      `activeWork` query refreshed by `activeWorkSignature`
- [x] Tests: guard unit test, lifecycle gate test, server `listActiveWork` test; typecheck of
      contracts, client-runtime, server, desktop, web clean except the known ISSUES.md entry
      (`UsageLimitRecoveryWorker.test.ts` `new Date()`)
- [x] User doc: `docs/user/keybindings.md` quit section
- [x] Commit implementation
- [x] Isolated desktop test run (2026-11-10, 4:55–5:09 PM PST (00:55–01:09Z)), built from
      `f905056df2` in a throwaway worktree, on a hidden Windows desktop:
  1. Quit with one thread working: dialog listed it, app stayed up.
  2. Keep open: dialog closed, window and thread kept running.
  3. Window close (X / Alt+F4 path): intercepted, dialog shown, window not closed.
  4. Quit anyway: app, backend and mock agent all exited cleanly, no orphans.
  5. Live update + auto-quit: dialog went 3 → 1 as two threads finished, then the app quit on
     its own when the last run ended (`quit confirmation settled`, `decision: quit`).

## Open questions for the user

1. Threads waiting on an **approval** lose that pending approval when the backend shuts down
   (questions survive). Recommendation: still don't block on them, as asked, but list them in
   the dialog under a "waiting for you" note. Not yet asked.
2. ~~macOS with every window closed~~ Resolved (Cameron, 2026-11-10): the right fix is a
   dedicated mini pop-up window, but we don't use macOS, so it's not implemented here. Logged in
   `ISSUES.md` for anyone picking up the fork.

## Things not to do

- Don't quit/restart the live T3 instance to test; use an isolated instance.
- Don't build in the main checkout: the live T3 runs from its `dist-electron/main.cjs` and
  `apps/server/dist/bin.mjs` (`vp run start:desktop`). Build in the test worktree.
- Don't use `apps/desktop/scripts/start-electron.mjs` for tests: it pins `--user-data-dir` to the
  real `%APPDATA%\t3code` profile.

## Isolated test setup

- Worktree `C:\Users\camer\git\t3code-quit-test` (detached at `f905056df2`), built with
  `vp run build:desktop`. Remove with `git worktree remove` when done.
- Harness in the session scratchpad `e2e/`: `HiddenLaunch.ps1` starts Electron on a separate
  Windows desktop (`CreateDesktop` + `STARTUPINFO.lpDesktop`), so nothing appears on screen;
  `driver.mjs` evaluates in the main process (`--inspect=9334`) or renderer
  (`--remote-debugging-port=9333`); `agent-slow.mjs` / `agent-long.mjs` wrap the mock ACP agent
  with a 40 s / 10 min `T3_ACP_PROMPT_DELAY_MS`.
- State: scratch `T3CODE_HOME`, `--user-data-dir` **and `APPDATA`**. The app sets its userData
  path from `APPDATA` (`DesktopUserData.resolveUserDataPath`), ignoring `--user-data-dir`; without
  the `APPDATA` override the test instance hit the live app's single-instance lock and exited
  (`process_singleton_win … Lock file can not be created`). The app-control pipe name derives
  from `T3CODE_HOME`.
- The launcher must keep running until Electron exits (`-Hold`); a launch whose PowerShell exited
  right away died within seconds.
- After a quit, restart continuation resumes interrupted runs on the next start (seen with the
  10-minute mock run). The mock agent's `T3_ACP_PROMPT_DELAY_MS` ignores Stop, so that run had to
  finish on its own.
- Don't `git stash`, `checkout --`, or `reset --hard` in this shared tree.
