# The second desktop's fork loses the dev machine: route fallback

## Goal

The fork reconnects to the dev machine from a machine without Tailscale (the second desktop), falling back to a route
that works.

## Environment

- The dev machine: `C:\Users\camer\git\t3code`, branch `master` (started at `39c63fa804`).
- The second desktop: LAN `192.0.2.20`, no Tailscale.
  Running upstream 0.1.13 since 2026-12-10 1:54 AM PST. Its thread
  [Switch the second desktop's T3 Code to the cinderblock fork](t3-thread://v2/35f7f37f-3b51-41f3-a593-17e73d49c301/mcp:launch:f8fc4f940d7fbc0084f76009dd2065c1fd75b21d24e72ceeed8235547aa0e48c)
  watches GitHub `master` and re-switches when a fix lands.
- Read-only data from the second desktop:
  [Read-only: dev machine routes and connection trace](t3-thread://v2/35f7f37f-3b51-41f3-a593-17e73d49c301/mcp:launch:2223eea22624878de416bb2cc31b5227b7d6f587f7bfce0d042c48a81f4df439),
  output in a private folder (`timeline.txt`).

## Findings

Full write-up: `plans/ATTEMPTS.md`, entry "2026-12-10 — the second desktop (no Tailscale) lost the dev machine".

- Premise refuted: the second desktop's saved route to the dev machine is the dev machine's public https address (upstream uses it
  too), plus a learned `http://<tailnet-ip>:3773`. No LAN route is saved; the client won't learn
  one for a token paired over https (upstream rule, left alone). The fork reconnected over https
  36 s after the 09:53:06Z loss.
- Cause of the loss: the dev machine answered slowly (descriptor handler 1.8–2.4 s under probe load).
- Fork amplifier: `f8808967e5` retried every descriptor read 3×, so the 2.5 s route check took
  ~9.5 s and the unreachable learned route ate the whole 30 s first reconnect attempt.

## Decision

Make the descriptor retry opt-in (`retryWhileBusy`) for this device's own backend only. No LAN
fallback, no credential-rule change.

## Progress

- [x] Second desktop data gathered (read-only).
- [x] Root cause and amplifier identified.
- [x] Fix; upstream test "gives up on a silent loopback or LAN address sooner than on a remote
      one" failed before, passes after. Blackhole timing 10,083 ms → 2,627 ms.
- [x] Client-runtime tests (6 files, 120), typecheck 45/45, lint clean.
- [x] ATTEMPTS.md entry; ISSUES.md entry for the dropped message.
- [x] Commit `e4bf014033`, pushed to `origin/master` 2026-12-10 ~2:36 AM PST (10:36Z); no CI
      runs on push. The dev machine's existing idle watcher (pid 7532) builds `master` once idle.
- [x] Second desktop re-switch: its idle watcher launched the fork at 2:42:51 AM PST; the second desktop reported
      `serverVersion` 0.1.14 at 2:45:25 AM PST (10:45:25Z). The dev machine's link to the second desktop: reachable.
- [ ] Live check of a second desktop → dev machine reconnect on the fork (needs the dev machine's next slowdown or a
      deliberate blip).

## Open questions

1. The dropped message during a reconnect (ISSUES.md). Recommend a separate fix: keep the
   message queued until the environment is back.
2. The dev machine's slow descriptor under `probeClaudeWorkspaceSnapshot` / `probeWorkTree` load. Belongs
   to the backend-load investigation in ATTEMPTS.md.
