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

- User chose: fix both defects (2026-12-16).
- User, 2026-12-16 noon: no fixed 10-point lead. The lead is proportional, "15% closer to 0":
  normal may spend 15% of what even pace has left. Read as
  `allowed = target + cap% × (100 − target)`; negative caps scale the target down. Caps and the
  drain lead are runtime settings.
- User: drain before a reset. Within the last 2 h of a weekly/monthly period, queued work may
  spend everything left: the target is even pace shifted 2 h early (2/168 = 1.19 points for a
  week), reaching 100% at 2 h before the reset.

## Fixes

- Defect 1: `holdUsageRoundingDips` (`packages/provider-core/src/server/usageLimits.ts`), applied
  in the registry merge: a same-reset drop under 2 points keeps the previous reading.
- Defect 2: `evaluateUsagePaceGate` reports `headroomPercent`; `UsagePacePacer` treats under
  2 points of headroom as near the cap, where only "all runs on the account settled" (plus a
  reading taken after) releases the next start; the 5-minute timer alone no longer does.
  Replayed against 12-16: the 6:34 AM start would have waited for Bad Apple (running until
  7:19 AM PST), and each later start for the account's running work.

## Proportional caps and end-of-period drain

- `allowedPercentForCap` in `packages/shared/src/usagePaceGate.ts`; target uses
  `elapsedShare(now + drain)` for weekly/monthly windows only. A 2 h shift on a 5-hour window
  would be 40% of it, so session windows keep plain pace.
- Settings: `usagePaceCaps.normal` default 10 → 15 (now a share, not points);
  `usagePaceDrainMinutes` (default 120, 0 = off), web Settings → Threads → Usage limits as a
  segmented control (Off, 1 h, 2 h, 4 h, 8 h). Mobile exposes only the gate on/off switch, as before.
- At 2026-12-16 9:22 AM PST (weekly 86%, 75.8% elapsed): old cap allowed 85.8%, new allows
  80.5%. If usage stays at 86%, normal-priority queued work holds until about 8:20 PM PST
  tonight (12-17 04:18Z).

## Progress

- [x] Investigation
- [x] Fixes + tests (`usageLimits`, `usagePaceGate`, `UsagePacePacer`; pace queue suites pass)
- [x] Commit, push (`da952284ff`); restart-when-idle at 10:21 AM PST exited: a stuck watcher
      from 2026-12-13 (PID 35092, launcher 39352) holds its lock. The dev machine runs `6eb256f3d3`.
- [x] Proportional caps + drain lead + settings + tests + translations
- [x] Commit, push (`1ac7e2a33e`, `b7dd13c73b`), Settings row checked in a dev server
- [x] Watcher fix `bcc0961257`: a hand launch (t3.vbs, 2026-12-13 5:33 PM PST) overwrote
      latest.txt mid-relaunch; the watcher now finds its own launcher's run by PID. Stopped
      35092/39352; new watcher PID 4952 started 2026-12-16 1:35 PM PST, relaunches when idle.
- [x] Relaunched: the dev machine 1:40 PM PST and the second desktop 2:03 PM PST, both on `56be5d40f5` (latest).
      The remote PC runs the installed upstream app "T3 Code (Beta)" 0.1.15, not this fork.
