import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { QueuedMessageId } from "@t3tools/contracts/queuedMessage";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "../orchestration-v2/UsageLimitRecoveryWorker.ts";
import createQueuedMessages from "../persistence/Migrations/fork/002_QueuedMessages.ts";
import addQueuedMessageContent from "../persistence/Migrations/fork/008_QueuedMessageContent.ts";
import addQueuedMessageRestore from "../persistence/Migrations/fork/009_QueuedMessageRestore.ts";
import addQueuedMessageHold from "../persistence/Migrations/fork/012_QueuedMessageHold.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ResetTriggerPacer from "../scheduling/ResetTriggerPacer.ts";
import * as UsagePacePacer from "../scheduling/UsagePacePacer.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as QueuedMessageService from "./QueuedMessageService.ts";
import * as LinkedThreadState from "../peer/LinkedThreadState.ts";

const START_MS = Date.parse("2026-07-01T09:00:00.000Z");

// Not in the provider registry, so the usage-pace gate stays out of these reset-pacing runs.
const UNPACED_INSTANCE_ID = ProviderInstanceId.make("claude-unlisted");

const providerWithWindow = (window: Partial<ServerProviderUsageWindow>): ServerProvider =>
  ({
    instanceId: "claude-main",
    usageLimits: {
      checkedAt: DateTime.formatIso(DateTime.makeUnsafe(START_MS)),
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "5-hour",
          usedPercent: 80,
          resetsAt: DateTime.formatIso(DateTime.makeUnsafe(START_MS + 60_000)),
          ...window,
        },
      ],
    },
  }) as unknown as ServerProvider;

const sendContext = {
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
};

const makeHarness = (options: {
  readonly providers: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly dispatches: Queue.Queue<readonly [string, number]>;
  readonly pacer?: Layer.Layer<ResetTriggerPacer.ResetTriggerPacer>;
  readonly awaitedStatus?: Ref.Ref<"running" | "completed">;
  readonly priorities?: Readonly<Record<string, number | null>>;
}) => {
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    dispatch: (command: OrchestrationV2ServerCommand) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((nowMs) =>
          Queue.offer(options.dispatches, [
            command.type === "message.dispatch" ? command.messageId : command.type,
            nowMs - START_MS,
          ] as const),
        ),
        Effect.as({ sequence: 1, storedEvents: [] } as never),
      ),
    getThreadShell: (threadId) =>
      Effect.gen(function* () {
        const status =
          threadId === ThreadId.make("thread-awaited") && options.awaitedStatus !== undefined
            ? yield* Ref.get(options.awaitedStatus)
            : "completed";
        return {
          id: threadId,
          archivedAt: null,
          settledOverride: null,
          status,
          latestRunCompletedAt: null,
          blockedOn: null,
          priority: options.priorities?.[threadId] ?? null,
        } as never;
      }),
    getThreadRecords: () => Effect.succeed({ thread: { id: "t" }, runs: [] } as never),
  });
  const providers = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Ref.get(options.providers),
    streamChanges: Stream.never,
  });
  return QueuedMessageService.layer.pipe(
    Layer.provide(LinkedThreadState.layerWithoutLinks),
    Layer.provideMerge(
      Layer.effectDiscard(
        createQueuedMessages.pipe(
          Effect.andThen(addQueuedMessageContent),
          Effect.andThen(addQueuedMessageRestore),
          Effect.andThen(addQueuedMessageHold),
        ),
      ),
    ),
    Layer.provide(UsagePacePacer.layer),
    Layer.provide(providers),
    Layer.provide(options.pacer ?? ResetTriggerPacer.layer),
    Layer.provide(threads),
    Layer.provide(Layer.mock(ThreadLaunch.ThreadLaunchService)({})),
    Layer.provide(Layer.mock(DocumentText.DocumentText)({})),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-queued-reset-pacing-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );
};

it.effect(
  "paces window-reset queued messages serially every 30s without delaying other triggers",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START_MS);
      const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
        providerWithWindow({ usedPercent: 80 }),
      ]);
      const awaitedStatus = yield* Ref.make<"running" | "completed">("running");
      const dispatches = yield* Queue.unbounded<readonly [string, number]>();
      const layer = makeHarness({
        providers,
        dispatches,
        awaitedStatus,
        priorities: {
          "thread-1": -1,
          "thread-2": null,
          "thread-3": 2,
        },
      });

      yield* Effect.gen(function* () {
        const queue = yield* QueuedMessageService.QueuedMessageService;
        const resetTrigger = {
          type: "window-reset" as const,
          accountKey: "claude-main",
          windowId: "five_hour",
        };
        for (const n of [1, 2, 3]) {
          yield* queue.enqueue({
            id: QueuedMessageId.make(`reset-${n}`),
            threadId: ThreadId.make(`thread-${n}`),
            messageId: MessageId.make(`msg-reset-${n}`),
            text: `Reset message ${n}`,
            trigger: resetTrigger,
            sendContext,
            origin: "user",
          });
        }
        yield* queue.enqueue({
          id: QueuedMessageId.make("at-1"),
          threadId: ThreadId.make("thread-at"),
          messageId: MessageId.make("msg-at-1"),
          text: "Timed message",
          trigger: {
            type: "at",
            at: DateTime.formatIso(DateTime.makeUnsafe(START_MS + 30_000)),
          },
          sendContext,
          origin: "user",
        });
        yield* queue.enqueue({
          id: QueuedMessageId.make("headroom-1"),
          threadId: ThreadId.make("thread-headroom"),
          messageId: MessageId.make("msg-headroom-1"),
          text: "Headroom message",
          trigger: {
            type: "headroom",
            accountKey: "claude-main",
            windowId: "five_hour",
            minRemainingPercent: 50,
            leadMinutes: 120,
          },
          sendContext,
          origin: "user",
        });
        yield* queue.enqueue({
          id: QueuedMessageId.make("thread-1"),
          threadId: ThreadId.make("thread-after"),
          messageId: MessageId.make("msg-thread-1"),
          text: "After-thread message",
          trigger: {
            type: "thread",
            threadId: ThreadId.make("thread-awaited"),
            until: "finished",
          },
          sendContext,
          origin: "user",
        });

        // Let the initial t=0 and t=15s ticks observe the pre-reset state with nothing due.
        yield* TestClock.adjust("15 seconds");
        assert.equal(yield* Queue.size(dispatches), 0);

        // Early reset plus awaited thread finishing before the t=30s tick.
        yield* Ref.set(providers, [
          providerWithWindow({
            usedPercent: 0,
            resetsAt: DateTime.formatIso(DateTime.makeUnsafe(START_MS + 30 * 60_000)),
          }),
        ]);
        yield* Ref.set(awaitedStatus, "completed");
        yield* TestClock.adjust("15 seconds");

        // First window-reset fires highest priority first, together with due non-reset triggers.
        const firstBatch = [
          yield* Queue.take(dispatches),
          yield* Queue.take(dispatches),
          yield* Queue.take(dispatches),
          yield* Queue.take(dispatches),
        ].toSorted((a, b) => a[0].localeCompare(b[0]));
        assert.deepEqual(firstBatch, [
          ["msg-at-1", 30_000],
          ["msg-headroom-1", 30_000],
          ["msg-reset-3", 30_000],
          ["msg-thread-1", 30_000],
        ]);
        assert.equal(yield* Queue.size(dispatches), 0);

        // Even if the first thread already pushed usage above 5%, the deferred reset rows
        // remembered their reset and still release at 30s intervals in priority order (0, then -1).
        yield* Ref.set(providers, [
          providerWithWindow({
            usedPercent: 25,
            resetsAt: DateTime.formatIso(DateTime.makeUnsafe(START_MS + 30 * 60_000)),
          }),
        ]);
        yield* TestClock.adjust("15 seconds");
        assert.equal(yield* Queue.size(dispatches), 0);

        yield* TestClock.adjust("15 seconds");
        assert.deepEqual(yield* Queue.take(dispatches), ["msg-reset-2", 60_000]);
        assert.equal(yield* Queue.size(dispatches), 0);

        yield* TestClock.adjust("15 seconds");
        assert.equal(yield* Queue.size(dispatches), 0);

        yield* TestClock.adjust("15 seconds");
        assert.deepEqual(yield* Queue.take(dispatches), ["msg-reset-1", 90_000]);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("shares the 30s cooldown between auto-resume and window-reset queued messages", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START_MS);
    const failedAt = DateTime.makeUnsafe(START_MS - 60_000);
    const resetAt = DateTime.formatIso(DateTime.makeUnsafe(START_MS + 15_000));
    const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
      providerWithWindow({ usedPercent: 100, resetsAt: resetAt }),
    ]);
    const dispatches = yield* Queue.unbounded<readonly [string, number]>();
    const pendingRecovery = yield* Ref.make<
      ReadonlyArray<ProjectionStore.ProjectionLimitRecoveryCandidate>
    >([
      {
        id: ThreadId.make("thread-auto"),
        lineage: {
          parentThreadId: null,
          rootThreadId: ThreadId.make("thread-auto"),
          relationshipToParent: null,
        },
        providerInstanceId: UNPACED_INSTANCE_ID,
        status: "failed",
        lastErrorClass: "usage_limit",
        usageLimitResetAt: resetAt,
        latestRunId: RunId.make("run:auto"),
        latestRunCompletedAt: failedAt,
        updatedAt: failedAt,
        archivedAt: null,
        settledOverride: null,
        pendingRuntimeRequest: null,
        limitRecovery: {
          runId: RunId.make("run:auto"),
          resetAt,
          autoResume: true,
          snooze: false,
        },
        snoozedUntil: null,
      },
    ]);

    const sharedPacer = ResetTriggerPacer.layer;
    const queueLayer = makeHarness({ providers, dispatches, pacer: sharedPacer });
    const recoveryLayer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(UsagePacePacer.layer),
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          sharedPacer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Ref.get(pendingRecovery).pipe(
                Effect.map((rows) =>
                  rows.map((row) => ({ ...row, latestRunModel: row.model ?? "test-model" })),
                ),
              ),
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < START_MS + 15_000 ? START_MS + 15_000 : null,
              ),
            getLimitLiftWatches: () => Effect.succeed([]),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Ref.get(providers),
            streamChanges: Stream.never,
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) =>
              Effect.gen(function* () {
                assert.equal(command.type, "message.dispatch");
                if (command.type !== "message.dispatch") {
                  return { sequence: 1, storedEvents: [] } as never;
                }
                const nowMs = yield* Clock.currentTimeMillis;
                yield* Ref.update(pendingRecovery, (rows) =>
                  rows.filter((row) => row.id !== command.threadId),
                );
                yield* Queue.offer(dispatches, [
                  `auto:${command.threadId}`,
                  nowMs - START_MS,
                ] as const);
                return { sequence: 1, storedEvents: [] } as never;
              }),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.never,
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      const queue = yield* QueuedMessageService.QueuedMessageService;
      yield* queue.enqueue({
        id: QueuedMessageId.make("queued-reset"),
        threadId: ThreadId.make("thread-queued"),
        messageId: MessageId.make("msg-queued-reset"),
        text: "Queued after reset",
        trigger: {
          type: "window-reset",
          accountKey: "claude-main",
          windowId: "five_hour",
        },
        sendContext,
        origin: "user",
      });

      // Both become due at +15s; only one may start, and the other waits 30s.
      yield* TestClock.adjust("15 seconds");
      const first = yield* Queue.take(dispatches);
      assert.equal(first[1], 15_000);
      assert.equal(yield* Queue.size(dispatches), 0);

      yield* TestClock.adjust("15 seconds");
      assert.equal(yield* Queue.size(dispatches), 0);

      yield* TestClock.adjust("15 seconds");
      const second = yield* Queue.take(dispatches);
      assert.equal(second[1], 45_000);
      assert.deepEqual([first[0], second[0]].sort(), ["auto:thread-auto", "msg-queued-reset"]);
    }).pipe(Effect.provide(Layer.merge(queueLayer, recoveryLayer)));
  }),
);

it.effect(
  "yields across workers so a higher-priority queued message beats normal auto-resumes",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START_MS);
      const failedAt = DateTime.makeUnsafe(START_MS - 60_000);
      const firstResetAt = DateTime.formatIso(DateTime.makeUnsafe(START_MS + 5_000));
      const secondResetAt = DateTime.formatIso(DateTime.makeUnsafe(START_MS + 15_000));
      const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
        providerWithWindow({ usedPercent: 100, resetsAt: secondResetAt }),
      ]);
      const dispatches = yield* Queue.unbounded<readonly [string, number]>();
      const makeRecovery = (
        id: string,
        resetAt: string,
        priority: number | null,
      ): ProjectionStore.ProjectionLimitRecoveryCandidate => ({
        id: ThreadId.make(id),
        lineage: {
          parentThreadId: null,
          rootThreadId: ThreadId.make(id),
          relationshipToParent: null,
        },
        providerInstanceId: UNPACED_INSTANCE_ID,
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
      const pendingRecovery = yield* Ref.make<
        ReadonlyArray<ProjectionStore.ProjectionLimitRecoveryCandidate>
      >([
        makeRecovery("thread-auto-first", firstResetAt, 5),
        makeRecovery("thread-auto-normal", secondResetAt, 0),
      ]);

      const sharedPacer = ResetTriggerPacer.layer;
      const queueLayer = makeHarness({
        providers,
        dispatches,
        pacer: sharedPacer,
        priorities: { "thread-queued-high": 2 },
      });
      const recoveryLayer = UsageLimitRecoveryWorker.layer.pipe(
        Layer.provide(UsagePacePacer.layer),
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            sharedPacer,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getLimitRecoveryCandidates: () =>
                Ref.get(pendingRecovery).pipe(
                  Effect.map((rows) =>
                    rows.map((row) => ({ ...row, latestRunModel: row.model ?? "test-model" })),
                  ),
                ),
              getLimitRecoveryWakeAt: (now) => {
                const nowMs = DateTime.toEpochMillis(now);
                if (nowMs < START_MS + 5_000) return Effect.succeed(START_MS + 5_000);
                if (nowMs < START_MS + 15_000) return Effect.succeed(START_MS + 15_000);
                return Effect.succeed(null);
              },
              getLimitLiftWatches: () => Effect.succeed([]),
            }),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Ref.get(providers),
              streamChanges: Stream.never,
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: (command) =>
                Effect.gen(function* () {
                  assert.equal(command.type, "message.dispatch");
                  if (command.type !== "message.dispatch") {
                    return { sequence: 1, storedEvents: [] } as never;
                  }
                  const nowMs = yield* Clock.currentTimeMillis;
                  yield* Ref.update(pendingRecovery, (rows) =>
                    rows.filter((row) => row.id !== command.threadId),
                  );
                  yield* Queue.offer(dispatches, [
                    `auto:${command.threadId}`,
                    nowMs - START_MS,
                  ] as const);
                  return { sequence: 1, storedEvents: [] } as never;
                }),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              streamDomainEvents: Stream.never,
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                autoResumeLimitedThreads: true,
                snoozeLimitedThreads: false,
              } as never),
              streamChanges: Stream.never,
            }),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const queue = yield* QueuedMessageService.QueuedMessageService;
        yield* queue.enqueue({
          id: QueuedMessageId.make("queued-high"),
          threadId: ThreadId.make("thread-queued-high"),
          messageId: MessageId.make("msg-queued-high"),
          text: "Priority 2 queued message",
          trigger: {
            type: "window-reset",
            accountKey: "claude-main",
            windowId: "five_hour",
          },
          sendContext,
          origin: "user",
        });

        // +5s: first auto-resume starts a 30s cooldown (until +35s).
        yield* TestClock.adjust("5 seconds");
        assert.deepEqual(yield* Queue.take(dispatches), ["auto:thread-auto-first", 5_000]);

        // +15s: both priority-0 auto-resume and priority-2 queued message become due and wait.
        yield* TestClock.adjust("10 seconds");
        assert.equal(yield* Queue.size(dispatches), 0);

        // +35s: cooldown expires, auto-resume wakes first (5s tick) but yields to priority-2 queue.
        yield* TestClock.adjust("20 seconds");
        assert.equal(yield* Queue.size(dispatches), 0);

        // +45s: queued message's 15s tick wins the slot ahead of priority-0 auto-resume.
        yield* TestClock.adjust("10 seconds");
        assert.deepEqual(yield* Queue.take(dispatches), ["msg-queued-high", 45_000]);

        // +75s: cooldown from +45s expires and queued is empty, so priority-0 auto-resume runs.
        yield* TestClock.adjust("30 seconds");
        assert.deepEqual(yield* Queue.take(dispatches), ["auto:thread-auto-normal", 75_000]);
      }).pipe(Effect.provide(Layer.merge(queueLayer, recoveryLayer)));
    }),
);
