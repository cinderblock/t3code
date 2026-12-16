# Pace-held threads drained, weekly Claude usage at 86% (2026-12-16)

## Goal

Find out why ~20 pace-held threads ran and left the Claude weekly allowance nearly spent.

## Findings

Data: read-only queries on `~/.t3/userdata/statev2.sqlite` (`fork_queued_messages`,
`fork_usage_samples`, `orchestration_v2_projection_runs` / `_messages`) and
`~/.t3/caches/claudeAgent.json`.

- **Nothing was released overnight.** From the 2026-12-15 evening to 2026-12-16 6:34 AM PST
  (14:34Z) every pace-queue send left within seconds of being queued while over pace, so they
  look like the user's own Send now (no override marker is stored to prove it).
  Weekly was over the normal cap all night (e.g. 82% at 8:01 PM PST vs allowed 77.9%).
- **The drain ran 6:34–8:45 AM PST (14:34–16:45Z):** 14 pace-queued messages in 12 threads, one
  every ~5 min (`USAGE_PACE_COOLDOWN_MS`). It began when even pace + 10 (normal cap) climbed past
  the 84% reading. Weekly went 84% → 86% during it. 7 pace-held messages are still pending.
- **Overnight usage came from ungated paths, by design:** the user's own evening sends (mobile/web
  until ~1:35 AM PST), agent continuations (background-command completions, delegate results,
  MCP sends from parent threads), and 3 idle `/compact` runs (`idleCompaction: beforeCacheExpires`).
  Weekly 82% (8:01 PM) → 84% (1:38 AM) → 85% (6:55 AM).
- **The week's lead predates last night:** 78% at 2026-12-15 12:04 PM PST. Now 86% at 75.8% of
  the week (resets 2026-12-18 2:00 AM PST). The normal cap (+10 over even pace) lets queued work
  run until usage is 10 points ahead, so the gate behaved as configured.
- **Defect 1, two readings disagree:** samples alternate by 1 point (85/86) between the SDK stream
  `rate_limit` event (`claudeRateLimitEventToUpdate`, `resetsAt` exactly `:00.000Z`, reads lower)
  and the `get_usage` probe (jittered `resetsAt`). `resolvePaceAccount` uses whichever is newest,
  so the lower one let 2 releases through at 8:36 and 8:45 AM PST while the probe said 86% > 85.3%.
- **Defect 2, in-flight runs are invisible:** "awaiting-fresh-usage" only needs a reading newer
  than the last start, not one that reflects it. With whole-percent readings and a 5-min cooldown,
  the gate starts a new thread every 5 min while still under the cap, however much the running
  ones will spend.

## Decisions already made (don't re-ask)

- User chose: fix both defects; keep the normal cap at +10 (2026-12-16).

## Fixes

- Defect 1: `holdUsageRoundingDips` (`packages/provider-core/src/server/usageLimits.ts`), applied
  in the registry merge: a same-reset drop under 2 points keeps the previous reading.
- Defect 2: `evaluateUsagePaceGate` reports `headroomPercent`; `UsagePacePacer` treats under
  2 points of headroom as near the cap, where only "all runs on the account settled" (plus a
  reading taken after) releases the next start; the 5-minute timer alone no longer does.
  Replayed against 12-16: the 6:34 AM start would have waited for Bad Apple (running until
  7:19 AM PST), and each later start for the account's running work.

## Progress

- [x] Investigation
- [x] Fixes + tests (`usageLimits`, `usagePaceGate`, `UsagePacePacer`; pace queue suites pass)
- [x] Commit, push (`da952284ff`), restart-when-idle launched 2026-12-16 10:21 AM PST (it builds)
