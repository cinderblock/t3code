# Cross-host thread blocks

## Goal

Let a thread block on (and `t3_send_later` wait for) a thread in a linked environment, not only
one on the same server. Asked 2026-12-14 after finding blocks are local-only. Builds on
`plans/thread-blocked-state.md`.

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\t3code\feature-cross-host-block`, branch
  `feature/cross-host-block`, from `origin/master` at `27939226ba`.
- Run tests with this worktree's own `node_modules/.bin/vp test run ...`.

## Decisions already made (don't re-ask)

1. The block gains an optional `environmentId`; absent means this environment (old rows keep working).
2. A blocker that can't be reached keeps the thread blocked, and the block shows it as unreachable.
   Only a confirmed "thread not found" from the peer counts as the blocker being gone (release).
3. User approved building it (2026-12-14, "yes").

## Design

- Contracts: `OrchestrationV2ThreadBlock` gets `environmentId?` and `unreachableSince?`.
  `thread.block` gets `blockerEnvironmentId?`. New server command/event pair to record reachability
  changes (only on change, never per poll). Queued `thread` trigger gets `environmentId?`.
  MCP `t3_thread_organize` block gets `blockerEnvironmentId`; `t3_send_later` gets `afterEnvironmentId`.
- Remote state is read with `t3_thread_read` (limit 1, runLimit 1) through `PeerMcpClient`
  (`apps/server/src/peer/LinkedThreadState.ts`), as the blocked thread, and mapped onto the shell fields `threadBlockReleased` needs. One shared reader with
  a short cache serves both the block sweep (1 min) and the queue reactor (15 s).
- Checks a remote block needs (exists, not already done, not waiting straight back on us) run before
  dispatch, in `ThreadMessageIntake.dispatchCommand` (clients) and the MCP handler (agents), never inside
  the orchestrator: a network call there would stall every other command. The orchestrator skips its
  local blocker checks for a remote blocker.
- Remote cycle check is one hop only (the peer's own block pointing back here). Deeper cross-host
  chains aren't walked; the user can always end a block.
- `ThreadBlockService`: event-driven sweeps stay local-only; the 1-minute sweep also polls remote
  blockers, deduped per blocker.
- MCP `status` for a remote blocker counts background work as unfinished (`waiting`), a bit stricter
  than the local rule. Fine for "finished".
- Web: picker also lists threads from environments the server links to that this client is connected
  to; labels resolve the blocker in its own environment and say when it's unreachable.
- Mobile: labels resolve the blocker in its own environment (mobile can't set blocks yet).

## Plan / steps

1. [x] Contracts
2. [x] Remote thread reader (peer)
3. [x] Orchestrator + projection: remote block, reachability event
4. [x] Pre-dispatch checks: intake + MCP
5. [x] ThreadBlockService remote polling + reachability
6. [x] Queued message trigger + `t3_send_later`
7. [x] Web picker and labels; mobile labels; i18n (11 locales)
8. [x] User docs (`docs/user/thread-sidebar.md`). [ ] Tool text evals: need paid API keys, waiting on approval.
9. [x] Tests (new: remote block release + reachability in `Orchestrator.control-reads.test.ts`), `vp run check` on changed paths
10. [x] Merged to master (`c8eeb033be`, `3ba9f6a37c`, `7bf1210399`), pushed, idle restart started 2026-12-14
11. [x] Integrated pass with two linked dev servers (2026-12-14): picker lists the linked machine's threads, block set from the menu, "Can't reach …" within a minute of the peer stopping, back to "Waiting on …" when it returns, released ~45 s after the remote thread settled. Organize hint shortened to "offline" (`50c292eb32`).
12. [ ] MCP tool-use evals for the new params ← blocked: no Anthropic key on this machine (env, repo `.env`, `~/.codex` proxy and `op` all checked); user declined the secret card

## Findings / gotchas

- `startup.enqueueCommand` runs inline once the server is ready, so a remote read in intake doesn't
  serialize other commands.
- Blocks are stored inside the thread's `payload_json`; new fields need no migration.
- `PeerForwarding` needs `ThreadManagementService`, which comes from the runtime the queue lives in:
  using it from the reader is a layer cycle. The reader uses `PeerMcpClient` + `PeerLinks` only.
- `ws.ts` builds RPC handlers per socket, so anything the intake needs per request
  (`HttpRouter.Request<"Requires", LinkedThreadState>` in binCli errors) must be captured in
  `Ws.layer` and provided per socket, like `PeerThreadRelay`.
- The queue reactor must never wait on a peer: it uses `peek` (last known reading, refresh in the
  background).
- `gt generate` reorders the whole catalog (~400k lines of churn); add only the new keys by hand.
- `workflows/WorkflowStore.ts(1128)` TS2769 is pre-existing, not from this branch.
- Two dev servers from one worktree: the second `vp run dev` fails on Vite's command lock once the first is up.
  Start the second backend with `apps/server/scripts/dev.ts` (`T3CODE_HOME`, `T3CODE_PORT`) and its web with
  `vp dev --bypass-lock` (`T3CODE_PORT`, `PORT`, `T3CODE_SINGLE_ORIGIN_DEV=1`). Add it to the client through its
  web port (`localhost:<webPort>`); the raw backend port fails the cross-origin `.well-known` fetch.
- Already failing on `master` before this merge: `ThreadLaunchService.test.ts` (4, Windows paths and layout
  command), `HandoffGit.test.ts` (3, spawns a missing `C:\Program Files\Git\ucrt64\bin\git.exe`), the `ws.test.ts`
  snapshot-access timeout, `AgentContextBudget` (budget now reset to the measured 66573). `check:changed` also
  fails `unused patches` (apps/docs peer dep) and `format` (other threads' untracked plans).

## Things not to do

- Don't touch the main checkout's working tree; other threads use it.
- Don't run repo-wide checks.
- Don't start a server against `~/.t3/userdata`.
