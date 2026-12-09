# Pace gate: Antigravity pools and draft priority

## Goal

1. Gemini sends on Antigravity are paced against the Gemini windows only, not "Claude and GPT".
2. A new thread drafted at High priority and queued for pace runs on its own (High has no cap).

## Findings

- 2026-12-08 4:48 PM PST (12-09 00:48Z) `~/.t3/caches/antigravity.json`: `3p-weekly`
  ("Claude and GPT models · Weekly") 100%, Gemini 5-hour 21%, Gemini weekly 50%.
  `windowAppliesToModel` in `packages/shared/src/usagePaceGate.ts` had no Antigravity rule, so the
  3p window at 100% held every `gemini-4-neon` send. `exhaustedUsageWindow` in
  `packages/shared/src/usageLimits.ts` already split the pools (`gemini-` vs `3p-` bucket ids).
- Default caps: high `null` (uncapped), normal +10, low 0. Server pacer honours thread priority.
- Queueing a draft for pace (`useQueuedMessageComposer.queueDraft`) sent `sendContext.launch`
  without the draft's Organize priority/tags; `QueuedMessageService.createLaunchThread` then
  created the thread at normal priority, so the server held it. The composer's own gate
  (`ChatView` `paceGateDecision` / `shouldHoldForPaceStable`) also read `activeThread.priority`,
  which is null for a draft, so it queued instead of sending.

## Plan

- [x] Shared `antigravityWindowAppliesToModel`, used by `exhaustedUsageWindow` and the pace gate.
- [x] `launch.priority` / `launch.tags` on `QueuedMessageSendContext`; server passes them to `thread.create`.
- [x] Web: queue path sends the draft's organize; composer gate uses draft priority.
- [x] Tests, typecheck, commit, relaunch when idle.

## Verification

- `usagePaceGate`, `usageLimits`, `QueuedMessageService`, `UsagePacePacer` suites pass; typecheck passes.
- `check:changed` leftovers not from this change: knip `isCiEnvironment` unused
  (`packages/shared/src/otelEnvironment.ts`), "unused patches" can't find pnpm, full test run timed out.
