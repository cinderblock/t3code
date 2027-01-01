import { CommandId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { routineSpan } from "@t3tools/shared/observability";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as UsagePacePacer from "../scheduling/UsagePacePacer.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";

const PACE_QUEUE_SOURCE = "pace-held-runs";
const WORKTREE_WAIT_RECHECK_MS = 5_000;
const RETRY_BACKOFF_MS = 60_000;

const affectsPaceQueue = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type.startsWith("provider-session.");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry;
  const pacePacer = yield* UsagePacePacer.UsagePacePacer;
  const maybeWorktreeTracker = yield* Effect.serviceOption(
    WorktreeSetupTracker.WorktreeSetupTracker,
  );
  const due = DueHint.make();
  const retryBackoffUntilMs = new Map<RunId, number>();

  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsPaceQueue(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  yield* forkParked(Stream.runForEach(providers.streamChanges, () => due.invalidate));

  return Effect.fn("UsagePaceQueueWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const candidates = yield* projections.getUsagePaceHeldRuns();
    if (candidates.length === 0) {
      retryBackoffUntilMs.clear();
      yield* pacePacer.setWaitingPriorities(PACE_QUEUE_SOURCE, new Map());
      yield* due.record(readVersion, Infinity, nowMs);
      return;
    }

    const activeRunIds = new Set(candidates.map((candidate) => candidate.runId));
    for (const runId of retryBackoffUntilMs.keys()) {
      if (!activeRunIds.has(runId)) retryBackoffUntilMs.delete(runId);
    }

    let acted = false;
    let deferredUntilMs: number | null = null;
    const noteDeferred = (nextCheckAtMs: number) => {
      if (deferredUntilMs === null || nextCheckAtMs < deferredUntilMs) {
        deferredUntilMs = nextCheckAtMs;
      }
    };

    const readyCandidates: Array<ProjectionStore.ProjectionUsagePaceHeldRun> = [];
    for (const candidate of candidates) {
      const backoffUntil = retryBackoffUntilMs.get(candidate.runId);
      if (backoffUntil !== undefined && nowMs < backoffUntil) {
        noteDeferred(backoffUntil);
        continue;
      }
      if (
        Option.isSome(maybeWorktreeTracker) &&
        (yield* maybeWorktreeTracker.value.workspaceIsHeld(candidate.threadId))
      ) {
        noteDeferred(nowMs + WORKTREE_WAIT_RECHECK_MS);
        continue;
      }
      readyCandidates.push(candidate);
    }

    const waitingByAccount = new Map<string, number>();
    for (const candidate of readyCandidates) {
      const slot = yield* pacePacer.tryAcquire({
        source: PACE_QUEUE_SOURCE,
        instanceId: candidate.providerInstanceId,
        model: candidate.model,
        priority: candidate.priority,
      });
      if (!slot.acquired) {
        noteDeferred(slot.nextCheckAtMs);
        if (slot.accountKey !== null && UsagePacePacer.isAccountContentionDeferral(slot.reason)) {
          const prev = waitingByAccount.get(slot.accountKey);
          if (prev === undefined || candidate.priority > prev) {
            waitingByAccount.set(slot.accountKey, candidate.priority);
          }
        }
        continue;
      }
      const started = yield* threads
        .dispatch({
          type: "queued-run.start",
          commandId: CommandId.make(`pace-resume:${candidate.runId}:${nowMs}`),
          threadId: candidate.threadId,
          runId: candidate.runId,
        })
        .pipe(
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.usage-pace-queue.resume-failed", {
              threadId: candidate.threadId,
              runId: candidate.runId,
              cause,
            }).pipe(
              Effect.andThen(slot.token === null ? Effect.void : pacePacer.release(slot.token)),
              Effect.as(false),
            ),
          ),
        );
      if (started) {
        retryBackoffUntilMs.delete(candidate.runId);
        acted = true;
      } else {
        const retryAt = nowMs + RETRY_BACKOFF_MS;
        retryBackoffUntilMs.set(candidate.runId, retryAt);
        noteDeferred(retryAt);
      }
    }

    yield* pacePacer.setWaitingPriorities(PACE_QUEUE_SOURCE, waitingByAccount);
    if (acted) return;
    yield* due.record(readVersion, deferredUntilMs ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    const sweep = yield* makeSweep;
    yield* scheduler.register("usage-pace-queue", sweep());
  }),
);
