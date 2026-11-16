# Usage pace restarts after a reset credit

## Goal

When a reset credit zeroes a usage window early, the "even pace" reference should restart at
that moment (0% → 100% at the window's normal reset), on by default, optional via a client
setting. The chart shows it as a sawtooth; meters, pace icons and "Even pace" text count from
the restart.

## Decisions already made (don't re-ask)

- Default on, toggle "Restart pace after a reset" in the thread details menu
  (`usagePaceRestartsOnReset` client setting). User asked for "optionally (default)".
- Meters and pace icons restart too, not just the chart (user: "yes", 2026-11-16).
- A restart is detected, not recorded from our own redemptions, so resets used in the
  Claude app / CLI count: usage falls to ≤5% from ≥10 points higher while `resetsAt`
  stays within 10 minutes of the previous value.

## Design

- Chart (`apps/web/src/components/quota/UsageHistoryChart.tsx`): detects every restart in
  the window's history client-side → sawtooth. Done in `4242e9012c`.
- Meters: server sets `restartedAt` on `ServerProviderUsageWindow` when it sees the drop,
  carries it while `resetsAt` is unchanged. Done in `mergeProviderSnapshot`
  (`apps/server/src/provider/ProviderRegistry.ts`), so it is persisted with the provider
  snapshot cache and survives server restarts. Usage-limit sources (cliproxy hub accounts)
  carry it in `UsageLimitSources.publish`, in memory only.
- `elapsedShare` in `packages/shared/src/usageLimits.ts` counts from `restartedAt` when set;
  web passes the setting through; mobile uses the default (on).

## Findings

- Real reset in history: `seven_day` 100% → 0% at 2026-11-15 6:22 PM PST (11-16 02:22Z),
  `resetsAt` unchanged (11-20 10:00Z). `resetsAt` jitters ±1 s between reads.
- Account switches can drop 73% → 33% with the same `resetsAt`; the ≤5% floor excludes them.

## Progress

- [x] Chart sawtooth + setting (`4242e9012c`)
- [x] `restartedAt` contract field + server carry (provider snapshots, usage-limit sources)
- [x] Shared pace math + web call sites honour the setting
- [x] Tests, typecheck, lint; committed; relaunch on idle queued
- [ ] Look at it in the running app after the relaunch
