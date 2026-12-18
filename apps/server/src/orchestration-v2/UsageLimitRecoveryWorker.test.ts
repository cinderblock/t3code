import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ResetTriggerPacer from "../scheduling/ResetTriggerPacer.ts";
import * as UsagePacePacer from "../scheduling/UsagePacePacer.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";
import { observeLimitLift } from "./UsageLimitRecoveryWorker.ts";

const pacingLayer = (settings: Parameters<typeof ServerSettings.layerTest>[0]) => {
  const settingsLayer = ServerSettings.layerTest(settings);
  return Layer.mergeAll(
    settingsLayer,
    ProviderRegistry.layerEmpty,
    ResetTriggerPacer.layer,
    UsagePacePacer.layer.pipe(
      Layer.provide(Layer.merge(ProviderRegistry.layerEmpty, settingsLayer)),
    ),
  );
};

/** A real runtime whose recovery candidates, resume dispatches and arming the test controls. */
const makeControlledWorkerDeps = (input: {
  readonly candidates: Ref.Ref<ReadonlyArray<ProjectionStore.ProjectionLimitRecoveryCandidate>>;
  readonly dispatch: (
    command: Parameters<ThreadManagement.ThreadManagementServiceShape["dispatch"]>[0],
  ) => Effect.Effect<void>;
  readonly autoArm?: (threadId: ThreadId) => Effect.Effect<void>;
}) => {
  const settings = { autoResumeLimitedThreads: true, snoozeLimitedThreads: false };
  const baseRuntime = ProviderReplayHarness.layerWithRegistry(
    { name: "usage-limit-recovery-pacing" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false, settings },
  );
  const controlled = Layer.mergeAll(
    Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: () =>
            Ref.get(input.candidates).pipe(
              Effect.map((rows) =>
                rows.map((row) => ({ ...row, latestRunModel: row.model ?? "claude-test" })),
              ),
            ),
          getLimitRecoveryWakeAt: () => Effect.succeed(null),
          getLimitLiftWatches: () => Effect.succeed([]),
        });
      }),
    ),
    Layer.effect(
      ThreadManagement.ThreadManagementService,
      Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        return ThreadManagement.ThreadManagementService.of({
          ...threads,
          dispatch: (command) =>
            input.dispatch(command).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
        });
      }),
    ),
    Layer.effect(
      Orchestrator.OrchestratorV2,
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const autoArm = input.autoArm;
        return Orchestrator.OrchestratorV2.of({
          ...orchestrator,
          ...(autoArm === undefined
            ? {}
            : { autoArmLimitRecovery: (arm) => autoArm(arm.threadId) }),
        });
      }),
    ),
  ).pipe(Layer.provide(baseRuntime));
  return Layer.mergeAll(baseRuntime, controlled, Scheduler.layer, pacingLayer(settings));
};

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
    };

    const databaseLayer = SqlitePersistence.layerMemory;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-recovery-worker" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer, runEffectWorker: false, settings },
    );
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      Scheduler.layer,
      pacingLayer(settings),
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(UsageLimitRecoveryWorker.layer);

      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(workerDeps));
  }),
);

it.effect("resumes multiple threads serially every 30 seconds without delaying arming", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const failedAt = DateTime.makeUnsafe(startMs - 60_000);
    const resetAt = DateTime.formatIso(DateTime.makeUnsafe(startMs));
    const armedCandidate = (
      id: string,
      priority: number | null = null,
    ): ProjectionStore.ProjectionLimitRecoveryCandidate => ({
      id: ThreadId.make(id),
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      status: "failed",
      lastErrorClass: "usage_limit",
      usageLimitResetAt: resetAt,
      latestRunId: RunId.make(`run:${id}`),
      latestRunCompletedAt: failedAt,
      updatedAt: failedAt,
      archivedAt: null,
      settledOverride: null,
      pendingRuntimeRequest: null,
      limitRecovery: {
        runId: RunId.make(`run:${id}`),
        resetAt,
        autoResume: true,
        snooze: false,
      },
      snoozedUntil: null,
      priority,
    });
    const unarmedCandidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
      ...armedCandidate("thread:unarmed"),
      usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 10 * 60_000)),
      limitRecovery: null,
    };
    const pending = yield* Ref.make<
      ReadonlyArray<ProjectionStore.ProjectionLimitRecoveryCandidate>
    >([
      armedCandidate("thread:low", -1),
      armedCandidate("thread:normal", null),
      armedCandidate("thread:high", 1),
      unarmedCandidate,
    ]);
    const resumed = yield* Queue.unbounded<readonly [string, number]>();
    const armed = yield* Queue.unbounded<readonly [string, number]>();
    const record = (queue: Queue.Queue<readonly [string, number]>, threadId: ThreadId) =>
      Effect.gen(function* () {
        const elapsedMs = (yield* Clock.currentTimeMillis) - startMs;
        yield* Ref.update(pending, (rows) => rows.filter((row) => row.id !== threadId));
        yield* Queue.offer(queue, [threadId, elapsedMs] as const);
      });
    const deps = makeControlledWorkerDeps({
      candidates: pending,
      dispatch: (command) => {
        assert.equal(command.type, "message.dispatch");
        return command.type === "message.dispatch"
          ? record(resumed, command.threadId)
          : Effect.void;
      },
      autoArm: (threadId) => record(armed, threadId),
    });
    yield* Effect.gen(function* () {
      yield* Layer.build(UsageLimitRecoveryWorker.layer);
      assert.deepEqual(yield* Queue.take(resumed), ["thread:high", 0]);
      assert.deepEqual(yield* Queue.take(armed), ["thread:unarmed", 0]);
      yield* TestClock.adjust("25 seconds");
      assert.equal(yield* Queue.size(resumed), 0);
      yield* TestClock.adjust("5 seconds");
      assert.deepEqual(yield* Queue.take(resumed), ["thread:normal", 30_000]);
      yield* TestClock.adjust("25 seconds");
      assert.equal(yield* Queue.size(resumed), 0);
      yield* TestClock.adjust("5 seconds");
      assert.deepEqual(yield* Queue.take(resumed), ["thread:low", 60_000]);
    }).pipe(Effect.provide(deps));
  }),
);

it.effect("releases the pacing slot when a resume dispatch fails so the next thread can go", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const failedAt = DateTime.makeUnsafe(startMs - 60_000);
    const resetAt = DateTime.formatIso(DateTime.makeUnsafe(startMs));
    const candidate = (id: string): ProjectionStore.ProjectionLimitRecoveryCandidate => ({
      id: ThreadId.make(id),
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      status: "failed",
      lastErrorClass: "usage_limit",
      usageLimitResetAt: resetAt,
      latestRunId: RunId.make(`run:${id}`),
      latestRunCompletedAt: failedAt,
      updatedAt: failedAt,
      archivedAt: null,
      settledOverride: null,
      pendingRuntimeRequest: null,
      limitRecovery: {
        runId: RunId.make(`run:${id}`),
        resetAt,
        autoResume: true,
        snooze: false,
      },
      snoozedUntil: null,
    });
    const pending = yield* Ref.make<
      ReadonlyArray<ProjectionStore.ProjectionLimitRecoveryCandidate>
    >([candidate("thread:broken"), candidate("thread:healthy")]);
    const resumed = yield* Queue.unbounded<readonly [string, number]>();
    const deps = makeControlledWorkerDeps({
      candidates: pending,
      dispatch: (command) =>
        Effect.gen(function* () {
          assert.equal(command.type, "message.dispatch");
          if (command.type !== "message.dispatch") return;
          if (command.threadId === ThreadId.make("thread:broken")) {
            return yield* Effect.die("dispatch failed");
          }
          const elapsedMs = (yield* Clock.currentTimeMillis) - startMs;
          yield* Ref.update(pending, (rows) => rows.filter((row) => row.id !== command.threadId));
          yield* Queue.offer(resumed, [command.threadId, elapsedMs] as const);
        }),
    });
    yield* Effect.gen(function* () {
      yield* Layer.build(UsageLimitRecoveryWorker.layer);
      assert.deepEqual(yield* Queue.take(resumed), ["thread:healthy", 0]);
    }).pipe(Effect.provide(deps));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it.effect.each([
    { cancel: "after its limit", cancelStatus: "failed", resumed: false },
    { cancel: "as its limit lands", cancelStatus: "cancel_requested", resumed: false },
    { cancel: "never", cancelStatus: null, resumed: true },
  ] as const)(
    "a delegated child whose task is cancelled $cancel resumes at the reset: $resumed",
    ({ cancel, cancelStatus, resumed }) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("claudeAgent");
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-test" };
        const cwd = yield* checkpointWorkspace("task-cancel-usage-limit");
        let limitInFlight: Effect.Effect<void> = Effect.void;
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: ClaudeProviderCapabilities,
          turns,
          onInterrupt: () => Effect.suspend(() => limitInFlight),
        });
        const sweeps = new Map<string, Effect.Effect<void>>();
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-task-cancel-usage-limit-",
          name: "task-cancel-usage-limit",
          adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
          settings: { autoResumeLimitedThreads: true },
          environmentDescriptor: descriptorOf(
            EnvironmentId.make("environment:task-cancel-limit"),
            "Task Cancel Limit",
          ),
        });
        const layerTest = Layer.merge(
          OrchestratorMcpService.layer,
          UsageLimitRecoveryWorker.layer.pipe(
            Layer.provide(Layer.merge(ResetTriggerPacer.layer, UsagePacePacer.layer)),
            Layer.provide(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(base));

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const parentThreadId = ThreadId.make("thread:task-cancel-limit-parent");
          // Read the cursor before forking: `streamDomainEvents` reads it only once the fiber
          // runs, so an event committed in between would be missed and the join would hang.
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            eventSink
              .latestSequence()
              .pipe(
                Effect.flatMap((afterSequence) =>
                  orchestrator
                    .streamDomainEventsFrom(afterSequence)
                    .pipe(
                      Stream.filter(predicate),
                      Stream.take(1),
                      Stream.runDrain,
                      Effect.forkScoped,
                    ),
                ),
              );
          const turnRunning = () =>
            watch(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-parent"),
            threadId: parentThreadId,
            projectId: ProjectId.make("project:task-cancel-limit"),
            title: "Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const parentRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-parent"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:start-parent"),
            text: "Delegate a review",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(parentRunning);
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
          const childRunning = yield* turnRunning();
          const delegation = {
            type: "delegated_task.request",
            commandId: CommandId.make("delegate"),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Review the change",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          } as const;
          yield* orchestrator.dispatch(delegation);
          yield* worker.drain();
          yield* Fiber.join(childRunning);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
          const childThreadId = task.childThreadId!;
          const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
          const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
            .providerTurns[0]!;
          const sweep = Effect.andThen(
            Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
            worker.drain(),
          );
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("environment:task-cancel-limit"),
            requestNamespace: "provider-session:task-cancel-limit",
            thread: {
              threadId: parentThreadId,
              providerSessionId: "provider-session:task-cancel-limit",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const cancelTask = Effect.gen(function* () {
            const result = yield* service.cancelTask(scope, {
              taskId: task.id,
              clientRequestId: "cancel-task",
            });
            yield* worker.drain();
            return result.status;
          });
          const now = yield* DateTime.now;
          const childFailed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === child.turn.runId &&
              event.payload.status === "failed",
          );
          const hitLimit = Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...childTurn, status: "failed", completedAt: now },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: childTurn.providerThreadId,
                providerTurnId: childTurn.id,
                runOrdinal: child.turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Claude usage limit reached.",
                  code: null,
                  retryable: null,
                  resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
                },
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(child.events, event),
            { discard: true },
          );
          let cancelled: string | null = null;
          if (cancel === "as its limit lands") {
            limitInFlight = hitLimit;
            cancelled = yield* cancelTask;
          } else {
            yield* hitLimit;
          }
          yield* Fiber.join(childFailed);
          yield* worker.drain();
          yield* sweep;
          if (cancel === "after its limit") cancelled = yield* cancelTask;
          if (cancel === "never") {
            const sibling = { ...delegation, commandId: CommandId.make("waiting-sibling") };
            yield* orchestrator.dispatch(sibling);
            const siblings = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents;
            const parked = yield* Deferred.make<void>();
            const start = yield* worker
              .runOnce({
                launchSlot: { capacity: 1, release: Deferred.succeed(parked, undefined) },
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(parked);
            yield* TestClock.adjust("59 seconds");
            yield* orchestrator.dispatch(sibling);
            assert.deepEqual(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.map(
                (item) => item.id,
              ),
              siblings.map((item) => item.id),
            );
            assert.lengthOf(turns, 2);
            yield* service.cancelTask(scope, {
              taskId: siblings.find((item) => item.id !== task.id)!.id,
              clientRequestId: "cancel-waiting",
            });
            yield* Fiber.join(start);
            yield* TestClock.adjust("1 second");
            assert.lengthOf(turns, 2);
          }
          assert.equal(cancelled, cancelStatus);
          if (cancel !== "never") yield* TestClock.adjust("1 minute");
          yield* sweep;
          const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(
            childAfter.messages.flatMap((message) =>
              message.role === "user" ? [message.text] : [],
            ),
            resumed ? ["Review the change", "Continue where you left off."] : ["Review the change"],
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );
});

describe("observeLimitLift", () => {
  const failedAtMs = Date.parse("2026-10-19T12:00:00.000Z");
  const reading = (
    minutesAfterFailure: number,
    windows: ReadonlyArray<readonly [string, number]>,
    unavailable = false,
  ) => ({
    checkedAt: DateTime.formatIso(DateTime.makeUnsafe(failedAtMs + minutesAfterFailure * 60_000)),
    windows: windows.map(([id, usedPercent]) => ({
      id,
      kind: "other" as const,
      label: id,
      usedPercent,
    })),
    ...(unavailable ? { unavailable: { reason: "probeFailed" as const } } : {}),
  });
  const run = (readings: ReadonlyArray<ReturnType<typeof reading> | undefined>) => {
    let exhausted: ReadonlySet<string> = new Set();
    const lifted: Array<boolean> = [];
    for (const limits of readings) {
      const observed = observeLimitLift(failedAtMs, limits, exhausted);
      exhausted = observed.exhausted;
      lifted.push(observed.lifted);
    }
    return lifted;
  };

  it.each([
    {
      name: "the full window empties",
      readings: [
        reading(1, [
          ["five_hour", 100],
          ["seven_day", 40],
          ["seven_day_fable", 0],
        ]),
        reading(20, [
          ["five_hour", 0],
          ["seven_day", 40],
          ["seven_day_fable", 0],
        ]),
      ],
      lifted: [false, true],
    },
    {
      name: "a reading from before the failure",
      readings: [reading(-1, [["five_hour", 100]]), reading(-1, [["five_hour", 0]])],
      lifted: [false, false],
    },
    {
      name: "the full window never observed",
      readings: [
        reading(1, [
          ["five_hour", 90],
          ["seven_day_fable", 0],
        ]),
        reading(20, [
          ["five_hour", 0],
          ["seven_day_fable", 0],
        ]),
      ],
      lifted: [false, false],
    },
    {
      name: "a window that only dips",
      readings: [reading(1, [["five_hour", 100]]), reading(20, [["five_hour", 60]])],
      lifted: [false, false],
    },
    {
      name: "another window still full",
      readings: [
        reading(1, [
          ["five_hour", 100],
          ["seven_day", 100],
        ]),
        reading(20, [
          ["five_hour", 0],
          ["seven_day", 100],
        ]),
      ],
      lifted: [false, false],
    },
    {
      name: "a failed probe",
      readings: [reading(1, [["five_hour", 100]]), reading(20, [["five_hour", 0]], true)],
      lifted: [false, false],
    },
    {
      name: "the full window missing from the new reading",
      readings: [reading(1, [["five_hour", 100]]), reading(20, [["seven_day", 0]])],
      lifted: [false, false],
    },
    {
      name: "no reading",
      readings: [undefined],
      lifted: [false],
    },
  ])("lift after $name", ({ readings, lifted }) => {
    assert.deepEqual(run(readings), lifted);
  });
});
