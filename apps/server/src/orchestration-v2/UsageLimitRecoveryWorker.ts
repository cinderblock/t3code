import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DueHint from "../scheduling/DueHint.ts";
import * as ResetTriggerPacer from "../scheduling/ResetTriggerPacer.ts";
import * as UsagePacePacer from "../scheduling/UsagePacePacer.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

const EXHAUSTED_PERCENT = 95;
const EMPTIED_PERCENT = 5;
// Status polling stops while no client is connected, which is when auto-resume matters.
const LIFT_POLL_MS = 15 * 60 * 1000;
const AUTO_RESUME_PACER_SOURCE = "usage-limit-recovery";

/**
 * Folds one usage reading into what is known about a limited run. A window full after the failure
 * is the one that blocked it; the limit lifted once every such window reads empty and none is full.
 * Without an observed full window there is no early lift: a false one loops "Continue" turns.
 */
export function observeLimitLift(
  failedAtMs: number,
  limits: ServerProviderUsageLimits | undefined,
  exhausted: ReadonlySet<string>,
): { readonly exhausted: ReadonlySet<string>; readonly lifted: boolean } {
  if (
    limits === undefined ||
    limits.unavailable !== undefined ||
    !(Date.parse(limits.checkedAt) > failedAtMs)
  )
    return { exhausted, lifted: false };
  const full = limits.windows.filter((window) => window.usedPercent >= EXHAUSTED_PERCENT);
  if (full.length > 0) {
    return {
      exhausted: new Set([...exhausted, ...full.map((window) => window.id)]),
      lifted: false,
    };
  }
  const lifted =
    exhausted.size > 0 &&
    [...exhausted].every((id) =>
      limits.windows.some((window) => window.id === id && window.usedPercent <= EMPTIED_PERCENT),
    );
  return { exhausted, lifted };
}

const usageLimitsByInstance = (providers: ReadonlyArray<ServerProvider>) =>
  new Map(
    providers.flatMap((provider) =>
      provider.usageLimits === undefined ? [] : [[provider.instanceId, provider.usageLimits]],
    ),
  );

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry;
  const resetPacer = yield* ResetTriggerPacer.ResetTriggerPacer;
  const pacePacer = yield* UsagePacePacer.UsagePacePacer;
  const scope = yield* Effect.scope;
  const due = DueHint.make();
  const liftObservations = new Map<string, ReadonlySet<string>>();
  const refreshRequestedAt = new Map<string, number>();
  const refreshing = new Set<string>();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  yield* forkParked(Stream.runForEach(providers.streamChanges, () => due.invalidate));

  const watchLimitLifts = Effect.fn("UsageLimitRecoveryWorker.watchLimitLifts", {
    attributes: routineSpan,
  })(function* (now: DateTime.Utc) {
    const nowMs = DateTime.toEpochMillis(now);
    const watches = yield* projections.getLimitLiftWatches(now);
    const limits = usageLimitsByInstance(yield* providers.getProviders);
    const keys = new Set<string>();
    let acted = false;
    for (const watch of watches) {
      const key = `${watch.threadId}:${watch.runId}:${watch.resetAt}`;
      keys.add(key);
      const observed = observeLimitLift(
        DateTime.toEpochMillis(watch.failedAt),
        limits.get(watch.providerInstanceId),
        liftObservations.get(key) ?? new Set(),
      );
      liftObservations.set(key, observed.exhausted);
      if (!observed.lifted) continue;
      acted = true;
      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`limit-lift:${key}`),
          threadId: watch.threadId,
          limitRecovery: {
            runId: watch.runId,
            resetAt: watch.resetAt,
            liftedAt: DateTime.formatIso(now),
          },
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.limit-recovery.lift-failed", {
              threadId: watch.threadId,
              cause,
            }),
          ),
        );
    }
    for (const key of liftObservations.keys()) if (!keys.has(key)) liftObservations.delete(key);
    for (const instanceId of new Set(watches.map((watch) => watch.providerInstanceId))) {
      const checkedMs = Date.parse(limits.get(instanceId)?.checkedAt ?? "") || 0;
      const lastMs = Math.max(checkedMs, refreshRequestedAt.get(instanceId) ?? 0);
      if (refreshing.has(instanceId) || nowMs - lastMs < LIFT_POLL_MS) continue;
      refreshing.add(instanceId);
      refreshRequestedAt.set(instanceId, nowMs);
      yield* providers
        .refreshInstance(instanceId)
        .pipe(
          Effect.ensuring(Effect.sync(() => refreshing.delete(instanceId))),
          Effect.forkIn(scope),
          Effect.asVoid,
        );
    }
    return { acted, watching: watches.length > 0 };
  });

  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = false;
    let deferredUntilMs: number | null = null;
    const resumeItems: Array<{
      readonly thread: ProjectionStore.ProjectionLimitRecoveryCandidate;
      readonly command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
      readonly priority: number;
    }> = [];
    for (const thread of candidates) {
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
        acted = true;
        yield* orchestrator
          .autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
                threadId: thread.id,
                cause,
              }),
            ),
          );
        continue;
      }
      if (command.type === "message.dispatch") {
        resumeItems.push({ thread, command, priority: thread.priority ?? 0 });
      }
    }
    const orderedResumes = resumeItems.toSorted((left, right) => right.priority - left.priority);
    yield* resetPacer.setWaitingPriority(
      AUTO_RESUME_PACER_SOURCE,
      orderedResumes[0]?.priority ?? null,
    );
    let remainingMaxPriority: number | null = null;
    const remainingPacePriorities = new Map<string, number>();
    for (const { thread, command, priority } of orderedResumes) {
      const paceSlot = yield* pacePacer.tryAcquire({
        source: AUTO_RESUME_PACER_SOURCE,
        instanceId: thread.providerInstanceId,
        model: thread.model,
        priority,
      });
      if (!paceSlot.acquired) {
        deferredUntilMs =
          deferredUntilMs === null
            ? paceSlot.nextCheckAtMs
            : Math.min(deferredUntilMs, paceSlot.nextCheckAtMs);
        if (
          paceSlot.accountKey !== null &&
          UsagePacePacer.isAccountContentionDeferral(paceSlot.reason)
        ) {
          const previous = remainingPacePriorities.get(paceSlot.accountKey);
          remainingPacePriorities.set(
            paceSlot.accountKey,
            previous === undefined ? priority : Math.max(previous, priority),
          );
        }
        continue;
      }
      const slot = yield* resetPacer.tryAcquire(AUTO_RESUME_PACER_SOURCE, priority);
      if (!slot.acquired) {
        if (paceSlot.token !== null) yield* pacePacer.release(paceSlot.token);
        deferredUntilMs =
          deferredUntilMs === null
            ? slot.nextAllowedAtMs
            : Math.min(deferredUntilMs, slot.nextAllowedAtMs);
        remainingMaxPriority =
          remainingMaxPriority === null ? priority : Math.max(remainingMaxPriority, priority);
        continue;
      }
      acted = true;
      yield* threads.dispatch(command).pipe(
        Effect.catchCause((cause) =>
          resetPacer.release(slot.token).pipe(
            Effect.andThen(
              paceSlot.token === null ? Effect.void : pacePacer.release(paceSlot.token),
            ),
            Effect.andThen(
              Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
                threadId: thread.id,
                cause,
              }),
            ),
          ),
        ),
      );
    }
    yield* resetPacer.setWaitingPriority(AUTO_RESUME_PACER_SOURCE, remainingMaxPriority);
    yield* pacePacer.setWaitingPriorities(AUTO_RESUME_PACER_SOURCE, remainingPacePriorities);
    const lifts = yield* watchLimitLifts(now);
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted || lifts.acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    const pollAt = lifts.watching ? nowMs + LIFT_POLL_MS : Infinity;
    yield* due.record(
      readVersion,
      Math.min(wakeAt ?? Infinity, pollAt, deferredUntilMs ?? Infinity),
      nowMs,
    );
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
