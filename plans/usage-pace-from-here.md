# Even pace starts again by itself

## Goal

After a burst early in the week, queued work waited days for even pace to catch up, then started
late. Even pace now starts again from current usage every few hours when usage is ahead, so what is
left is spread evenly to the reset and queued work waits hours. The file name is from the first
version, a **Pace from here** button.

## Decisions already made (don't re-ask)

- User, 2026-12-23: automatic restarts replace the **Pace from here** and **Undo** buttons.
  Setting "Even out usage every": 3 h, 6 h, 12 h, or 24 h; default 6 h.
- Restart only when ahead. Behind pace, the unspent share stays available, so a quiet night is not
  spread thin over the rest of the week.
- Not continuous: a line that always restarted would never hold anything. Not under 3 h: an even
  week is about 0.6% an hour and Claude reports whole percents.
- 5-hour limits never restart. 100% is still reached at the "Spend leftover usage before reset" lead.

## How it holds together

- `duePaceStart` (shared) decides: at most once per period, periods counted from the window's start,
  so every host restarts at about the same time without talking to the others. It needs no memory
  beyond `paceStart`, so a server that was off catches up on its first reading.
- `restartUsagePace` (provider-core) applies it to every reading in `ProviderRegistry`. `paceStart`
  is carried, saved, and dropped at rollover in `carryUsageRestarts`, as before.
- The priority lead (Normal +15%) counts from the window's own pace, not from the restart. If it
  renewed at each restart, the queue could spend 15% of what is left every period and use up the
  limit early. A restarted limit allows whichever is higher: that lead, or the restarted line.
- mobile-nitro has no pace gate settings at all, so it does not get this one either.

## Progress

- [x] Button version (571f1d8a726, 3ac1dc35467), now removed
- [x] Automatic restarts, setting on web and mobile, translations, user docs
- [x] Tests and checks pass. In an isolated app on real usage (89%), pace restarted by itself, Fable
      at 0% was left alone, and the setting saved, survived a reload, and reset.
- [x] Replay of 7 recorded weeks, Normal priority: longest hold 52 to 150 h before (one light week
      had none), 6.7 h or less at 6 h. A queue that is always busy still lasts until the reset at
      every interval. The mobile setting is type-checked only, not run on a device.
- [x] Commit, push
- [x] The second desktop updated to the same commit; both machines relaunch by themselves when idle
