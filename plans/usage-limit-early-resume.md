# Resume usage-limited threads when the limit lifts early

## Goal

Threads stopped by a provider usage limit auto-resume (Settings → Threads → Usage limits) only
when the clock passes the `resetAt` from the provider's error. When the limit lifts earlier — a
provider-wide early reset, or a redeemed reset credit — they keep waiting. Detect the early lift
from polled usage windows and resume (or wake, for snooze-only) right away.

## Environment / context

- Recovery worker: `apps/server/src/orchestration-v2/UsageLimitRecoveryWorker.ts` (scheduler
  tick every 5 s, gated by a `DueHint`).
- Recovery state: `OrchestrationV2LimitRecovery` in `packages/contracts/src/orchestrationV2.ts`
  (`runId`, `resetAt`, `autoResume`, `snooze`, `requestId`), on the thread.
- Orchestrator: arming/validation in `Orchestrator.ts` (`thread.metadata.update` with
  `limitRecovery`, `autoArmLimitRecovery`), resume validation in `dispatchMessage`
  (`usageLimitContinuationOfRunId`).
- SQL: `ProjectionStore.getLimitRecoveryCandidates` / `getLimitRecoveryWakeAt`.
- Usage windows: `ServerProvider.usageLimits` per provider instance via
  `ProviderRegistry.getProviders` / `streamChanges`. Precedent for reading them:
  `QueuedMessageService` window-reset triggers (`findTriggerWindow`, `RESET_EPSILON_PERCENT = 5`).
- Provider status polling only runs while a client holds a background lease
  (`BackgroundPolicy.shouldRunScopeWork`), every 5 min by default. Redeeming a reset credit
  re-probes the instance itself.

## Decisions already made (don't re-ask)

- User approved building it (2026-11-06).
- Scope: providers that publish per-instance usage windows (Claude, Codex, Antigravity).
  CLIProxy hub accounts are not mapped to provider instances; out of scope for now.

## Design

1. `limitRecovery.liftedAt` (optional ISO time): set once the worker confirms an early lift.
   Effective due time everywhere = `liftedAt ?? resetAt` (candidate SQL, wake-at SQL, worker
   command, dispatch validation, limit-snooze handling). Carried across later recovery updates
   for the same run/reset.
2. Recording the lift: worker dispatches `thread.metadata.update` with
   `limitRecovery: { runId, resetAt, liftedAt }`. The decider clears a limit snooze
   (`snoozedUntil === resetAt`), so snooze-only threads wake; auto-resume threads are then picked
   up by the normal resume path on the next sweep.
3. Detection (pure function, in-memory observations per `thread:run:resetAt`):
   - A usage reading for the thread's instance with `checkedAt` after the run failed, showing a
     window at ≥ 95% used, marks that window as the one that blocked.
   - A later reading where every blocking window is ≤ 5% used and no window is ≥ 95% → lifted.
   - Never observed exhausted (no windows, probe failed, never ≥ 95%) → no early resume; the
     scheduled reset still applies. Conservative on purpose: a false lift would loop "Continue".
   - Observations are in memory; a restart only loses early detection until exhaustion is seen again.
4. Polling while nobody is connected: for instances with pending recoveries whose usage reading is
   older than 15 min, the worker calls `ProviderRegistry.refreshInstance` (forked, not blocking
   the tick). The worker wakes on provider changes.

## Plan / steps

- [x] 1. Contracts: `liftedAt` on `OrchestrationV2LimitRecovery` + update schema.
- [x] 2. Orchestrator: validation + decider (carry `liftedAt`, clear limit snooze, effective due
      for snooze and for dispatch validation).
- [x] 3. ProjectionStore: effective due in candidate + wake-at SQL; lift-candidate query.
- [x] 4. Worker: detection, lift dispatch, refresh polling, provider-change invalidation.
- [x] 5. Tests: detection function table; orchestrator accepts early resume after lift and
      rejects without it; snooze cleared on lift.
- [x] 6. Clients: check banners (web `UsageLimitRecoveryBanner`, mobile card) for wording that
      lies after a lift; docs `docs/user/thread-sidebar.md` usage-limits paragraph.
- [x] 7. `vp run check:changed`, commit.

## Findings / gotchas

- Usage polling is lease-gated: with no client connected nothing refreshes usage, which is
  exactly when auto-resume matters. Hence step 4's own refresh.
- The orchestrator rejects a usage-limit continuation while `resetAt > now`
  (`Orchestrator.ts` dispatchMessage) and while `snoozedUntil > now`; both need the effective due.

## Progress log

- [x] Confirmed no early-reset path exists today (usage/credit code never touches recovery).
- [x] Implemented contracts, orchestrator, SQL, worker, web/mobile banners, user docs.
- [x] Tests: `observeLimitLift` table, `lifted-early` orchestrator scenario (future `liftedAt`
      rejected, snooze cleared, later choice keeps the lift, resume accepted before `resetAt`),
      SQL assertions for watches/candidates/wake-at. `vp run check:changed` passed.
- [ ] Not verified against a real early reset (needs one to happen); watch the
      `orchestration-v2.limit-recovery.lift-failed` log if a lift misbehaves.

## Things not to do

- Don't resume on "some window has room": model-scoped windows (e.g. `seven_day_fable`) can sit
  at 0% while the blocking window is full.
