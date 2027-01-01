import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import { type QueuedMessageError, QueuedMessageId } from "@t3tools/contracts/queuedMessage";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_USAGE_PACE_CAPS } from "@t3tools/contracts/settings";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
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
  readonly onDispatch?: (command: OrchestrationV2ServerCommand) => Effect.Effect<void>;
  /** Runs whenever the reactor reads usage, which is after it reads the queue. */
  readonly onReadUsage?: Effect.Effect<void>;
  readonly landedMessageIds?: ReadonlyArray<string>;
  readonly seed?: Effect.Effect<unknown, SqlError.SqlError, SqlClient.SqlClient>;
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
        Effect.andThen(options.onDispatch?.(command) ?? Effect.void),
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
    getThreadRecords: (_threadId, _fields, filter) =>
      Effect.succeed({
        runs: [],
        thread: {},
        messages: (filter?.messageIds ?? []).filter((id) => options.landedMessageIds?.includes(id)),
      } as never),
  });
  const providers = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.andThen(options.onReadUsage ?? Effect.void, Ref.get(options.providers)),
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
          yield* addQueuedMessageHold;
          yield* options.seed ?? Effect.void;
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
        lineage: {
          parentThreadId: null,
          rootThreadId: ThreadId.make("thread-low-limited"),
          relationshipToParent: null,
        },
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
            yield* addQueuedMessageHold;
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

const HELD_THREAD = ThreadId.make("thread-held");
const MINUTE_MS = 60_000;

/** A low-priority thread that starts out over pace, and falls back on pace with `recover`. */
const makeHeldThread = Effect.fnUntraced(function* (
  overrides: Pick<
    Parameters<typeof makeHarness>[0],
    "onDispatch" | "onReadUsage" | "landedMessageIds" | "seed"
  > = {},
) {
  yield* TestClock.setTime(START_MS);
  const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
    makeProvider(makeLimits(START_MS, 40, 55)),
  ]);
  const sent = yield* Ref.make<
    ReadonlyArray<Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>>
  >([]);
  const layer = makeHarness({
    ...overrides,
    providers,
    dispatches: yield* Queue.unbounded<readonly [string, number]>(),
    activity: yield* Ref.make<UsagePacePacer.AccountRunActivity>({
      activeCount: 1,
      latestCompletedAtMs: null,
    }),
    priorities: { [HELD_THREAD]: -1 },
    onDispatch: (command) =>
      command.type === "message.dispatch"
        ? Ref.update(sent, (all) => [...all, command]).pipe(
            Effect.andThen(overrides.onDispatch?.(command) ?? Effect.void),
          )
        : Effect.void,
  });
  const recover = Clock.currentTimeMillis.pipe(
    Effect.flatMap((nowMs) => Ref.set(providers, [makeProvider(makeLimits(nowMs, 10, 10))])),
    Effect.andThen(TestClock.adjust("15 seconds")),
  );
  return { layer, sent, recover };
});

const enqueueTimed = Effect.fnUntraced(function* (name: string, dueMinutes: number) {
  const queue = yield* QueuedMessageService.QueuedMessageService;
  return yield* queue.enqueue({
    id: QueuedMessageId.make(name),
    threadId: HELD_THREAD,
    messageId: MessageId.make(`msg-${name}`),
    text: `Do ${name}`,
    trigger: { type: "at", at: iso(START_MS + dueMinutes * MINUTE_MS) },
    sendContext,
    origin: "agent",
  });
});

const statusOf = Effect.fnUntraced(function* (name: string) {
  const queue = yield* QueuedMessageService.QueuedMessageService;
  return (yield* queue.list({})).messages.find((message) => message.id === name)?.status;
});

it.effect("timed messages held for pace go out as one turn, in due order", () =>
  Effect.gen(function* () {
    const { layer, sent, recover } = yield* makeHeldThread();
    yield* Effect.gen(function* () {
      const queue = yield* QueuedMessageService.QueuedMessageService;
      yield* enqueueTimed("second", 60);
      yield* enqueueTimed("first", 1);
      yield* enqueueTimed("future", 600);
      yield* TestClock.adjust("90 minutes");

      const held = new Map(
        (yield* queue.list({})).messages.map((message) => [message.id as string, message]),
      );
      assert.strictEqual(held.get("first")?.paceHeldSince, iso(START_MS + MINUTE_MS));
      assert.strictEqual(held.get("second")?.paceHeldSince, iso(START_MS + 60 * MINUTE_MS));
      assert.isUndefined(held.get("future")?.paceHeldSince);
      assert.deepStrictEqual(yield* Ref.get(sent), []);

      yield* recover;
      const commands = yield* Ref.get(sent);
      assert.deepStrictEqual(
        commands.map((command) => command.text),
        [
          [
            "[2 scheduled messages were due for this thread, so they were sent together, oldest first.]",
            `[1 of 2] Scheduled for ${iso(START_MS + MINUTE_MS)}, sent 1h 29m late, held for usage pace`,
            "Do first",
            `[2 of 2] Scheduled for ${iso(START_MS + 60 * MINUTE_MS)}, sent 30m late, held for usage pace`,
            "Do second",
          ].join("\n\n"),
        ],
      );
      assert.strictEqual(commands[0]?.createdBy, "agent");
      assert.strictEqual(yield* statusOf("first"), "sent");
      assert.strictEqual(yield* statusOf("second"), "sent");
      assert.strictEqual(yield* statusOf("future"), "pending");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("choosing a later time ends a message's hold", () =>
  Effect.gen(function* () {
    const { layer } = yield* makeHeldThread();
    yield* Effect.gen(function* () {
      const queue = yield* QueuedMessageService.QueuedMessageService;
      const { id } = yield* enqueueTimed("moved", 1);
      yield* TestClock.adjust("2 minutes");
      const at = iso(START_MS + 60 * MINUTE_MS);
      const moved = yield* queue.update({ id, trigger: { type: "at", at } });
      assert.isUndefined(moved.paceHeldSince);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a message cancelled or edited as its batch is claimed stays out of that turn", () =>
  Effect.gen(function* () {
    const race = yield* Ref.make<Effect.Effect<unknown, QueuedMessageError>>(Effect.void);
    const { layer, sent, recover } = yield* makeHeldThread({
      onReadUsage: Ref.getAndSet(race, Effect.void).pipe(Effect.flatten, Effect.orDie),
    });
    yield* Effect.gen(function* () {
      const queue = yield* QueuedMessageService.QueuedMessageService;
      const edited = yield* enqueueTimed("edited", 1);
      const cancelled = yield* enqueueTimed("cancelled", 2);
      yield* enqueueTimed("third", 3);
      yield* enqueueTimed("fourth", 4);
      yield* TestClock.adjust("30 minutes");
      yield* Ref.set(
        race,
        Effect.andThen(
          queue.cancel({ id: cancelled.id }),
          queue.update({ id: edited.id, text: "Do it differently" }),
        ),
      );
      yield* recover;
      const [command, ...others] = yield* Ref.get(sent);
      assert.deepStrictEqual(others, []);
      assert.include(command?.text, "Do third");
      assert.include(command?.text, "Do fourth");
      assert.notInclude(command?.text, "Do edited");
      assert.notInclude(command?.text, "Do cancelled");
      assert.strictEqual(yield* statusOf("cancelled"), "cancelled");
      assert.strictEqual(yield* statusOf("edited"), "pending");

      yield* TestClock.adjust("5 minutes");
      yield* recover;
      assert.include((yield* Ref.get(sent))[1]?.text, "Do it differently");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a combined send that fails leaves every message to retry on its own", () =>
  Effect.gen(function* () {
    const refuse = yield* Ref.make(true);
    const { layer, sent, recover } = yield* makeHeldThread({
      onDispatch: () =>
        Ref.get(refuse).pipe(
          Effect.flatMap((refused) => (refused ? Effect.die("refused") : Effect.void)),
        ),
    });
    yield* Effect.gen(function* () {
      const queue = yield* QueuedMessageService.QueuedMessageService;
      const one = yield* enqueueTimed("one", 1);
      yield* enqueueTimed("two", 2);
      yield* TestClock.adjust("10 minutes");
      yield* recover;
      assert.strictEqual(yield* statusOf("one"), "failed");
      assert.strictEqual(yield* statusOf("two"), "failed");

      yield* Ref.set(refuse, false);
      assert.strictEqual((yield* queue.sendNow({ id: one.id })).status, "sent");
      const [combined, retried, ...others] = yield* Ref.get(sent);
      assert.deepStrictEqual(others, []);
      assert.strictEqual(retried?.text, "Do one");
      assert.strictEqual(retried?.messageId, one.messageId);
      assert.notStrictEqual(combined?.messageId, one.messageId);
      assert.strictEqual(yield* statusOf("two"), "failed");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "a combined send cut off by a restart settles by whether its turn reached the thread",
  () =>
    Effect.gen(function* () {
      const insert = (id: string, sentMessageId: string) =>
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
          INSERT INTO fork_queued_messages (
            id, thread_id, message_id, text, trigger_json, send_context_json, status, origin,
            created_at, updated_at, sent_message_id
          ) VALUES (
            ${id}, ${HELD_THREAD}, ${`msg-${id}`}, ${id},
            ${`{"type":"at","at":"${iso(START_MS)}"}`},
            '{"runtimeMode":"full-access","interactionMode":"default"}', 'sending', 'agent',
            ${iso(START_MS)}, ${iso(START_MS)}, ${sentMessageId}
          )
        `,
        );
      const { layer, sent, recover } = yield* makeHeldThread({
        landedMessageIds: ["batch-landed"],
        seed: Effect.all([
          insert("landed-1", "batch-landed"),
          insert("landed-2", "batch-landed"),
          insert("lost", "batch-lost"),
        ]),
      });
      yield* Effect.gen(function* () {
        yield* recover;
        assert.strictEqual(yield* statusOf("landed-1"), "sent");
        assert.strictEqual(yield* statusOf("landed-2"), "sent");
        assert.strictEqual(yield* statusOf("lost"), "failed");
        assert.deepStrictEqual(yield* Ref.get(sent), []);
      }).pipe(Effect.provide(layer));
    }),
);
