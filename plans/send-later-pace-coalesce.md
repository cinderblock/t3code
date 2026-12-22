# Send-later messages held for usage pace doubled up (2026-12-21)

## Goal

1. Timed send-later messages that wait on usage pace in one thread arrive as one turn.
2. Agents can see that a due message is held, and what is already pending when they schedule.

## Decisions already made (don't re-ask)

- User, 2026-12-21: build both parts. Pacer caps and cooldown, and scheduled tasks, stay as they
  are. No new UI.
- Only `at` messages join. They join in due order, neighbours only, so a message that can't join
  splits the turn rather than being overtaken.
- These stay separate: agent and user messages (one turn has one author), different models,
  provider commands (only read at the start of a message), guest messages, clashing context chips,
  and anything past the per-turn text, image, or attachment limits.
- A lone message 5 or more minutes late gets a one-line label too. Send now sends the text as is.

## How it holds together

- `012_QueuedMessageHold` adds `pace_held_since` and `sent_message_id`.
- The claim matches each row's `updated_at`, so a row cancelled or edited after the tick read it
  stays out of the turn. An edited one is picked up on a later tick.
- A combined turn has its own message id, new per attempt and stored on every row it carries.
  After a crash, a row whose message is in the thread settles as sent; otherwise it fails visibly,
  as before, and is never re-sent automatically.
- A failed combined send fails every row, each of which can be retried alone.

## Findings

- Live database, read-only, 2026-12-21: the takkel benchmark thread is the only one with two
  pending messages. No held pair has been delivered back to back yet.
- Checked for a second cause, timed messages queueing behind a long run: none since 2026-12-01.
  That path would still give separate turns, since it is the thread's own run queue.
- `update` reported success when the row had already been claimed, losing the edit. It now fails.
- Four queue tests were already failing on master from stale fixtures. Fixed in their own commit.
- A row already held when this ships shows the restart as its `pace_held_since`. Its due time is
  still right.

## Progress

- [x] Code, tests, user docs
- [x] Merge to master and push
- [ ] Relaunch when idle (`C:\temp\t3runs\restart-when-idle.log`)

## Open questions

1. The approved paid run of the two send-later cases in `evals/mcp-tool-use` (on Sonnet 5.6) is
   blocked on a working key. The one saved for T3 Code's Claude API provider (`~/.t3/userdata/secrets/`,
   2026-10-19) now gets `401 invalid x-api-key`, so all 4 samples errored at $0 on 2026-12-22. No model
   has been scored on the new `t3_send_later` description. With a new key saved there, rerun:
   `node mcp-tool-use/run.ts --model claude-sonnet-5-6 --case send-later-once-at-usage-reset,control-repeating-work-stays-scheduled-task --out runs/<name>`
