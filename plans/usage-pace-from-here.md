# Restart usage pace from here

## Goal

After a burst early in the week, queued work waits for even pace to catch up, then starts late.
A **Pace from here** button starts the pace line at current usage and time, so what is left is
spread evenly to the reset and queued work can start now, slower than usual.

## Decisions already made (don't re-ask)

- User, 2026-12-22: build the button (sets x0, y0), saved on the server per account and limit,
  cleared at the reset, with an undo. y1 stays at 100%. x1 is the existing
  "Spend leftover usage before reset" setting. It stays manual: a line that always re-anchored
  would never hold anything.
- The chart's dashed line shows the pace the queue follows, so it ends at that setting's lead
  (2 h by default) before the reset.

## How it holds together

- `paceStart: { at, usedPercent }` on `ServerProviderUsageWindow`, carried next to `restartedAt` in
  `carryUsageRestarts`. It ends at rollover, on a reset credit, or when usage falls 2 or more points
  below it (another account signed in). It is saved with the provider status cache.
- `elapsedShare` is the one pace line for the gate, meters, and icons. The line is now straight
  from its start to 100% at (reset - lead). Before, the whole line was shifted 2 h early, so it
  began a week at 1.2%. The gate differs from before by at most 1.2 points, early in a week.
- `usage.setPaceStart` -> `ProviderRegistry.setUsagePaceStart`: for every instance on the account,
  marks each limit of that length that is ahead of pace. One behind pace (Fable at 0%) is left
  alone, since starting it from here would tighten it.
- Each environment has its own queue and its own start. The button and Undo set every connected
  environment signed in to the account, on web and mobile alike (user, 2026-12-23; the web card
  first set only the environment it showed). An offline environment keeps its old pace.
- Clients must not pre-check the scope with `readEnvironmentScope`: another host's session may not
  have loaded, which reads as "no" and skips it silently. The command itself waits for the session.
- No MCP tool: it would let an agent loosen its own pacing.

## Progress

- [x] Contract, pace math, registry, RPC
- [x] Web card, mobile and mobile-nitro account screens, translations, user docs
- [x] Tests and checks
- [x] Dev server on real usage (81% used): set, undo, and set again work, the send button goes from
      held to sendable, Fable stays unmarked, and the start survives a server restart. The mobile
      screens are type-checked only, not run on a device.
- [x] Commit, push; relaunch watchers started on Noook and Quasar
- [x] Web card sets every connected environment (unit-tested; not tried with two live hosts)
