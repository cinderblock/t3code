import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_USAGE_PACE_CAPS,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  QueuedMessageId,
  RunId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type ServerProvider,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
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
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ResetTriggerPacer from "../scheduling/ResetTriggerPacer.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as UsagePacePacer from "../scheduling/UsagePacePacer.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as QueuedMessageService from "./QueuedMessageService.ts";
import * as LinkedThreadState from "../peer/LinkedThreadState.ts";

const START_MS = Date.parse("2026-07-08T12:00:00.000Z");
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const INSTANCE_ID = ProviderInstanceId.make("claude-main");

function makeProvider(limits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId: INSTANCE_ID,
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", email: "user@example.com" },
    usageLimits: limits,
  } as unknown as ServerProvider;
}

// Halfway through both 5-hour and 7-day windows -> expected = 50%.
function makeLimits(
  checkedAtMs: number,
  sessionUsed: number,
  weeklyUsed: number,
): ServerProviderUsageLimits {
  return {
    checkedAt: iso(checkedAtMs),
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: sessionUsed,
        windowDurationMins: 300,
        resetsAt: iso(START_MS + 150 * 60_000),
      },
      {
        id: "seven_day",
        kind: "weekly",
        label: "Weekly",
        usedPercent: weeklyUsed,
        windowDurationMins: 7 * 24 * 60,
        resetsAt: iso(START_MS + 3.5 * 24 * 60 * 60_000),
      },
    ],
  };
}

const sendContext = {
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
};

// A delivery already passed the queue's own pace slot, so a pace-held run queue must not hold it.
const userDispatchesWithoutPaceBypass: string[] = [];

const makeHarness = (options: {
  readonly providers: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly dispatches: Queue.Queue<readonly [string, number]>;
  readonly activity: Ref.Ref<UsagePacePacer.AccountRunActivity>;
  readonly priorities: Readonly<Record<string, number | null>>;
}) => {
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    dispatch: (command: OrchestrationV2ServerCommand) =>
      Clock.currentTimeMillis.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (
              command.type === "message.dispatch" &&
              command.createdBy === "user" &&
              command.bypassUsagePace !== true
            ) {
              userDispatchesWithoutPaceBypass.push(command.messageId);
            }
          }),
        ),
        Effect.flatMap((nowMs) =>
          Queue.offer(options.dispatches, [
            command.type === "message.dispatch" ? command.messageId : command.type,
            nowMs - START_MS,
          ] as const),
        ),
        Effect.as({ sequence: 1, storedEvents: [] } as never),
      ),
    getThreadShell: (threadId) =>
      Effect.succeed({
        id: threadId,
        archivedAt: null,
        settledOverride: null,
        status: "completed",
        latestRunCompletedAt: null,
        blockedOn: null,
        priority: options.priorities[threadId] ?? null,
        providerInstanceId: INSTANCE_ID,
        modelSelection: { instanceId: INSTANCE_ID, model: "claude-sonnet-4-6" },
      } as never),
    getThreadRecords: () => Effect.succeed({ runs: [], thread: {} } as never),
  });
  const providers = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Ref.get(options.providers),
    streamChanges: Stream.never,
    refreshUsageLimits: () => Effect.void,
  });
  const settings = ServerSettings.layerTest({
    usagePaceGateEnabled: true,
    usagePaceCaps: DEFAULT_USAGE_PACE_CAPS,
  });
  return QueuedMessageService.layer.pipe(
    Layer.provide(LinkedThreadState.layerWithoutLinks),
    Layer.provide(UsagePacePacer.layerWithActivity(() => Ref.get(options.activity))),
    Layer.provide(providers),
    Layer.provide(ResetTriggerPacer.layer),
    Layer.provide(threads),
    Layer.provide(Layer.mock(ThreadLaunch.ThreadLaunchService)({})),
    Layer.provide(Layer.mock(DocumentText.DocumentText)({})),
    Layer.provide(settings),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-pace-gate-" })),
    Layer.provide(
      Layer.effectDiscard(
        Effect.gen(function* () {
          yield* createQueuedMessages;
          yield* addQueuedMessageContent;
          yield* addQueuedMessageRestore;
        }),
      ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
    ),
    Layer.provide(NodeServices.layer),
  );
};

it.effect(
  "gates pace, at, and window-reset messages by priority cap and allows sendNow override",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START_MS);
      // Expected = 50%. Usage = 55% weekly (over low's 0% cap, within normal's +10% cap).
      const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
        makeProvider(makeLimits(START_MS, 40, 55)),
      ]);
      const activity = yield* Ref.make<UsagePacePacer.AccountRunActivity>({
        activeCount: 1,
        latestCompletedAtMs: null,
      });
      const dispatches = yield* Queue.unbounded<readonly [string, number]>();

      const layer = makeHarness({
        providers,
        dispatches,
        activity,
        priorities: {
          "thread-high": 1,
          "thread-normal": null,
          "thread-low-pace": -1,
          "thread-low-at": -1,
          "thread-low-override": -1,
        },
      });

      yield* Effect.gen(function* () {
        const queue = yield* QueuedMessageService.QueuedMessageService;
        yield* queue.enqueue({
          id: QueuedMessageId.make("q-low-pace"),
          threadId: ThreadId.make("thread-low-pace"),
          messageId: MessageId.make("msg-low-pace"),
          text: "low pace",
          trigger: { type: "pace" },
          sendContext,
          origin: "user",
        });
        yield* TestClock.adjust("1 second");
        yield* queue.enqueue({
          id: QueuedMessageId.make("q-low-at"),
          threadId: ThreadId.make("thread-low-at"),
          messageId: MessageId.make("msg-low-at"),
          text: "low scheduled",
          trigger: { type: "at", at: iso(START_MS) },
          sendContext,
          origin: "user",
        });
        yield* queue.enqueue({
          id: QueuedMessageId.make("q-low-override"),
          threadId: ThreadId.make("thread-low-override"),
          messageId: MessageId.make("msg-low-override"),
          text: "low override",
          trigger: { type: "pace" },
          sendContext,
          origin: "user",
        });
        yield* queue.enqueue({
          id: QueuedMessageId.make("q-normal-pace"),
          threadId: ThreadId.make("thread-normal"),
          messageId: MessageId.make("msg-normal-pace"),
          text: "normal pace",
          trigger: { type: "pace" },
          sendContext,
          origin: "user",
        });
        yield* queue.enqueue({
          id: QueuedMessageId.make("q-high-pace"),
          threadId: ThreadId.make("thread-high"),
          messageId: MessageId.make("msg-high-pace"),
          text: "high pace",
          trigger: { type: "pace" },
          sendContext,
          origin: "user",
        });

        // Next reactor tick: high (unlimited) and normal (+10%, 55% <= 60%) dispatch; all low stay held.
        yield* TestClock.adjust("15 seconds");
        const firstBatch = [yield* Queue.take(dispatches), yield* Queue.take(dispatches)];
        assert.deepStrictEqual(
          firstBatch.map(([id]) => id),
          ["msg-high-pace", "msg-normal-pace"],
        );
        assert.strictEqual(yield* Queue.size(dispatches), 0);

        // sendNow immediately dispatches a held low-priority message even while over pace.
        const forced = yield* queue.sendNow({ id: QueuedMessageId.make("q-low-override") });
        assert.strictEqual(forced.status, "sent");
        assert.strictEqual((yield* Queue.take(dispatches))[0], "msg-low-override");

        // Drop usage under pace (40%) with a fresh timestamp after cooldown (5 minutes).
        yield* TestClock.adjust("5 minutes");
        yield* Ref.set(providers, [
          makeProvider(makeLimits(START_MS + 5 * 60_000 + 15_000, 40, 40)),
        ]);
        yield* TestClock.adjust("15 seconds");
        // Only ONE low-priority message dispatches; the second waits on the 5-minute cooldown!
        assert.strictEqual((yield* Queue.take(dispatches))[0], "msg-low-pace");
        assert.strictEqual(yield* Queue.size(dispatches), 0);
        assert.deepStrictEqual(userDispatchesWithoutPaceBypass, []);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("holds low-priority usage-limit auto-resumes when weekly usage is over pace", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START_MS);
    const failedAt = DateTime.makeUnsafe(START_MS - 60_000);
    const resetAt = iso(START_MS);
    const dispatches = yield* Queue.unbounded<string>();
    const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
      makeProvider(makeLimits(START_MS, 0, 70)),
    ]);
    const pending = yield* Ref.make<
      ReadonlyArray<ProjectionStore.ProjectionLimitRecoveryCandidate>
    >([
      {
        id: ThreadId.make("thread-low-limited"),
        status: "failed",
        lastErrorClass: "usage_limit",
        latestRunId: RunId.make("run:low"),
        usageLimitResetAt: resetAt,
        archivedAt: null,
        settledOverride: null,
        pendingRuntimeRequest: null,
        latestRunCompletedAt: failedAt,
        updatedAt: failedAt,
        limitRecovery: {
          runId: RunId.make("run:low"),
          resetAt,
          autoResume: true,
          snooze: false,
        },
        snoozedUntil: null,
        priority: -1,
        providerInstanceId: INSTANCE_ID,
        model: "claude-sonnet-4-6",
      },
    ]);

    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        UsagePacePacer.layerWithActivity(() =>
          Effect.succeed({ activeCount: 0, latestCompletedAtMs: null }),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          ResetTriggerPacer.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Ref.get(pending).pipe(
                Effect.map((rows) =>
                  rows.map((row) => ({ ...row, latestRunModel: row.model ?? "test-model" })),
                ),
              ),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
            getLimitLiftWatches: () => Effect.succeed([]),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Ref.get(providers),
            streamChanges: Stream.never,
            refreshUsageLimits: () => Effect.void,
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) =>
              Ref.set(pending, []).pipe(
                Effect.andThen(
                  Queue.offer(
                    dispatches,
                    command.type === "message.dispatch" ? command.threadId : command.type,
                  ),
                ),
                Effect.as({ sequence: 1, storedEvents: [] } as never),
              ),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.never,
          }),
          ServerSettings.layerTest({
            autoResumeLimitedThreads: true,
            snoozeLimitedThreads: false,
            usagePaceGateEnabled: true,
            usagePaceCaps: DEFAULT_USAGE_PACE_CAPS,
          }),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      // Weekly is 70% > 50% expected -> low-priority auto-resume stays held.
      yield* TestClock.adjust("15 seconds");
      assert.strictEqual(yield* Queue.size(dispatches), 0);

      // Once weekly drops under pace (40%) and the worker wakes at 5m, it resumes.
      yield* Ref.set(providers, [makeProvider(makeLimits(START_MS + 5 * 60_000, 0, 40))]);
      yield* TestClock.adjust("5 minutes");
      assert.strictEqual(yield* Queue.take(dispatches), ThreadId.make("thread-low-limited"));
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("requeues or sends a failed queued message with a clean failure detail", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START_MS);
    const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
      makeProvider(makeLimits(START_MS, 20, 20)),
    ]);
    const shouldFail = yield* Ref.make(true);
    const dispatchedIds = yield* Ref.make<ReadonlyArray<string>>([]);
    const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
      dispatch: (command: OrchestrationV2ServerCommand) =>
        Effect.gen(function* () {
          if (yield* Ref.get(shouldFail)) {
            return yield* Effect.fail(new Error("Provider is temporarily unavailable") as never);
          }
          yield* Ref.update(dispatchedIds, (ids) => [...ids, command.commandId]);
          return { sequence: 1, storedEvents: [] } as never;
        }),
      getThreadShell: (threadId) =>
        Effect.succeed({
          id: threadId,
          archivedAt: null,
          settledOverride: null,
          status: "completed",
          latestRunCompletedAt: null,
          blockedOn: null,
          priority: 1,
          providerInstanceId: INSTANCE_ID,
          modelSelection: { instanceId: INSTANCE_ID, model: "claude-sonnet-4-6" },
        } as never),
      getThreadRecords: () => Effect.succeed({ runs: [], thread: {} } as never),
    });
    const layer = QueuedMessageService.layer.pipe(
      Layer.provide(LinkedThreadState.layerWithoutLinks),
      Layer.provide(
        UsagePacePacer.layerWithActivity(() =>
          Effect.succeed({ activeCount: 0, latestCompletedAtMs: null }),
        ),
      ),
      Layer.provide(
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Ref.get(providers),
          streamChanges: Stream.never,
          refreshUsageLimits: () => Effect.void,
          refreshInstance: () => Effect.succeed([]),
        }),
      ),
      Layer.provide(ResetTriggerPacer.layer),
      Layer.provide(threads),
      Layer.provide(Layer.mock(ThreadLaunch.ThreadLaunchService)({})),
      Layer.provide(Layer.mock(DocumentText.DocumentText)({})),
      Layer.provide(
        ServerSettings.layerTest({
          usagePaceGateEnabled: true,
          usagePaceCaps: DEFAULT_USAGE_PACE_CAPS,
        }),
      ),
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-requeue-" })),
      Layer.provide(
        Layer.effectDiscard(
          Effect.gen(function* () {
            yield* createQueuedMessages;
            yield* addQueuedMessageContent;
            yield* addQueuedMessageRestore;
          }),
        ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
      ),
      Layer.provide(NodeServices.layer),
    );

    yield* Effect.gen(function* () {
      const queue = yield* QueuedMessageService.QueuedMessageService;
      const id = QueuedMessageId.make("q-transient-fail");
      yield* queue.enqueue({
        id,
        threadId: ThreadId.make("thread-fail"),
        messageId: MessageId.make("msg-fail"),
        text: "Retry me",
        trigger: { type: "pace" },
        sendContext,
        origin: "user",
      });

      yield* TestClock.adjust("15 seconds");
      const failed = (yield* queue.list({})).messages.find((message) => message.id === id);
      assert.strictEqual(failed?.status, "failed");
      assert.strictEqual(failed?.failureDetail, "Provider is temporarily unavailable");

      // Requeue moves it back to pending and clears failureDetail.
      yield* Ref.set(shouldFail, false);
      const requeued = yield* queue.requeue({ id });
      assert.strictEqual(requeued.status, "pending");
      assert.isNull(requeued.failureDetail);

      yield* TestClock.adjust("15 seconds");
      const sent = (yield* queue.list({})).messages.find((message) => message.id === id);
      assert.strictEqual(sent?.status, "sent");
      assert.strictEqual((yield* Ref.get(dispatchedIds)).length, 1);
    }).pipe(Effect.provide(layer));
  }),
);
