import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as UsagePacePacer from "../scheduling/UsagePacePacer.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";
import * as UsagePaceQueueWorker from "./UsagePaceQueueWorker.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as LinkedThreadState from "../peer/LinkedThreadState.ts";

const INSTANCE_ID = ProviderInstanceId.make("codex");
const MODEL_SELECTION = { instanceId: INSTANCE_ID, model: "gpt-5.1-codex" };
const BASE_TIME_MS = Date.parse("2026-07-01T12:00:00.000Z");

function makeProvider(input: {
  readonly checkedAtMs: number;
  readonly weeklyUsedPercent: number;
  readonly sessionUsedPercent?: number;
}): ServerProvider {
  const checkedAt = DateTime.formatIso(DateTime.makeUnsafe(input.checkedAtMs));
  // 50% elapsed on both 7-day weekly (10080m) and 5-hour session (300m) windows.
  const weeklyResetAt = DateTime.formatIso(
    DateTime.makeUnsafe(input.checkedAtMs + 3.5 * 24 * 60 * 60_000),
  );
  const sessionResetAt = DateTime.formatIso(
    DateTime.makeUnsafe(input.checkedAtMs + 2.5 * 60 * 60_000),
  );
  return {
    driver: ProviderDriverKind.make("codex"),
    instanceId: INSTANCE_ID,
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated", email: "user@example.com" },
    checkedAt,
    models: [],
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "session",
          kind: "session",
          label: "5h",
          usedPercent: input.sessionUsedPercent ?? input.weeklyUsedPercent,
          windowDurationMins: 300,
          resetsAt: sessionResetAt,
        },
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: input.weeklyUsedPercent,
          windowDurationMins: 10080,
          resetsAt: weeklyResetAt,
        },
      ],
    },
  } as unknown as ServerProvider;
}

describe("ThreadMessageIntake usage pace holding", () => {
  const baseIntakeLayer = ServerConfig.layerTest(process.cwd(), {
    prefix: "t3-pace-intake-",
  }).pipe(
    Layer.provideMerge(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(LinkedThreadState.layerWithoutLinks),
  );

  it.effect(
    "holds over-pace normal client messages and respects bypassUsagePace and high priority",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(BASE_TIME_MS);
        // 65% used at 50% elapsed => +15% ahead of pace (exceeds Normal +10% cap, allowed for High null cap).
        const overPaceProvider = makeProvider({
          checkedAtMs: BASE_TIME_MS - 60_000,
          weeklyUsedPercent: 65,
        });
        const underPaceProvider = makeProvider({
          checkedAtMs: BASE_TIME_MS - 60_000,
          weeklyUsedPercent: 55,
        });
        const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>([overPaceProvider]);
        const priorityByThread = new Map<string, number>([
          ["thread-normal", 0],
          ["thread-high", 1],
        ]);
        const captured: OrchestrationV2ServerCommand[] = [];

        const envLayer = Layer.mergeAll(
          baseIntakeLayer,
          Layer.mock(ProviderRegistry)({
            getProviders: Ref.get(providersRef),
            streamChanges: Stream.never,
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            hasReceipt: () => Effect.succeed(false),
            getThreadShell: (threadId) =>
              Effect.succeed({
                id: threadId,
                priority: priorityByThread.get(threadId) ?? 0,
                modelSelection: MODEL_SELECTION,
              } as never),
            dispatch: (command) => {
              captured.push(command);
              return Effect.succeed({ sequence: 1, storedEvents: [] } as never);
            },
          }),
        );

        yield* Effect.gen(function* () {
          // 1. Unmodified client send on over-pace Normal thread -> held.
          yield* ThreadMessageIntake.dispatchCommand(
            {
              type: "message.dispatch",
              commandId: CommandId.make("cmd-normal-hold"),
              threadId: ThreadId.make("thread-normal"),
              messageId: MessageId.make("msg-1"),
              text: "Hello from app.t3.codes",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            },
            { managesProviders: true },
          );

          // 2. Fork Ctrl+Enter override (`bypassUsagePace: true`) -> NOT held.
          yield* ThreadMessageIntake.dispatchCommand(
            {
              type: "message.dispatch",
              commandId: CommandId.make("cmd-normal-bypass"),
              threadId: ThreadId.make("thread-normal"),
              messageId: MessageId.make("msg-2"),
              text: "Urgent override",
              attachments: [],
              bypassUsagePace: true,
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            },
            { managesProviders: true },
          );

          // 3. High-priority thread (cap null = unlimited) -> NOT held.
          yield* ThreadMessageIntake.dispatchCommand(
            {
              type: "message.dispatch",
              commandId: CommandId.make("cmd-high"),
              threadId: ThreadId.make("thread-high"),
              messageId: MessageId.make("msg-3"),
              text: "High priority turn",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "mobile",
            },
            { managesProviders: true },
          );

          // 4. Forged client `holdForUsagePace: true` while under pace -> stripped.
          yield* Ref.set(providersRef, [underPaceProvider]);
          yield* ThreadMessageIntake.dispatchCommand(
            {
              type: "message.dispatch",
              commandId: CommandId.make("cmd-under-forged"),
              threadId: ThreadId.make("thread-normal"),
              messageId: MessageId.make("msg-4"),
              text: "Under pace with forged flag",
              attachments: [],
              holdForUsagePace: true,
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            },
            { managesProviders: true },
          );
        }).pipe(Effect.provide(envLayer));

        assert.equal(captured.length, 4);
        const [first, second, third, fourth] = captured;
        assert.equal(first?.type === "message.dispatch" ? first.holdForUsagePace : undefined, true);
        assert.equal(
          second?.type === "message.dispatch" ? second.holdForUsagePace : undefined,
          undefined,
        );
        assert.equal(
          third?.type === "message.dispatch" ? third.holdForUsagePace : undefined,
          undefined,
        );
        assert.equal(
          fourth?.type === "message.dispatch" ? fourth.holdForUsagePace : undefined,
          undefined,
        );
      }),
  );

  it.effect("holds over-pace new-thread launches and honors bypassUsagePace", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(BASE_TIME_MS);
      const overPaceProvider = makeProvider({
        checkedAtMs: BASE_TIME_MS - 60_000,
        weeklyUsedPercent: 65,
      });
      const capturedLaunches: Array<ThreadLaunchService.ThreadLaunchInput> = [];

      const envLayer = Layer.mergeAll(
        baseIntakeLayer,
        Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([overPaceProvider]),
          streamChanges: Stream.never,
        }),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (input) => {
            capturedLaunches.push(input);
            return Effect.succeed({
              threadId: ThreadId.make("thread-new"),
              projection: { messages: [] },
              resumed: false,
            } as never);
          },
        }),
      );

      yield* Effect.gen(function* () {
        yield* ThreadMessageIntake.launchThread({
          commandId: CommandId.make("launch-hold"),
          projectId: ProjectId.make("proj-1"),
          title: "New thread",
          modelSelection: MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: { text: "Start work", attachments: [] },
          createdBy: "user",
          creationSource: "mobile",
        });

        yield* ThreadMessageIntake.launchThread({
          commandId: CommandId.make("launch-bypass"),
          projectId: ProjectId.make("proj-1"),
          title: "Urgent new thread",
          modelSelection: MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: { text: "Start now", attachments: [], bypassUsagePace: true },
          createdBy: "user",
          creationSource: "web",
        });
      }).pipe(Effect.provide(envLayer));

      assert.equal(capturedLaunches.length, 2);
      assert.equal(capturedLaunches[0]?.initialMessage?.holdForUsagePace, true);
      assert.equal(capturedLaunches[1]?.initialMessage?.holdForUsagePace, undefined);
    }),
  );

  it.effect(
    "does not hold interactive sends on probeFailed or stale usage and refreshes usage in background",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(BASE_TIME_MS);
        const probeFailedProvider: ServerProvider = {
          ...makeProvider({ checkedAtMs: BASE_TIME_MS - 60_000, weeklyUsedPercent: 65 }),
          usageLimits: {
            checkedAt: DateTime.formatIso(DateTime.makeUnsafe(BASE_TIME_MS - 60_000)),
            windows: [],
            unavailable: { reason: "probeFailed" },
          },
        };
        const staleProvider = makeProvider({
          checkedAtMs: BASE_TIME_MS - 2 * 60 * 60_000,
          weeklyUsedPercent: 10,
        });
        const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>([probeFailedProvider]);
        const refreshes = yield* Ref.make(0);
        const captured: OrchestrationV2ServerCommand[] = [];

        const envLayer = Layer.mergeAll(
          baseIntakeLayer,
          Layer.mock(ProviderRegistry)({
            getProviders: Ref.get(providersRef),
            refreshUsageLimits: () => Ref.update(refreshes, (n) => n + 1),
            streamChanges: Stream.never,
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            hasReceipt: () => Effect.succeed(false),
            getThreadShell: (threadId) =>
              Effect.succeed({
                id: threadId,
                priority: 0,
                modelSelection: MODEL_SELECTION,
              } as never),
            dispatch: (command) => {
              captured.push(command);
              return Effect.succeed({ sequence: 1, storedEvents: [] } as never);
            },
          }),
        );

        yield* Effect.gen(function* () {
          yield* ThreadMessageIntake.dispatchCommand(
            {
              type: "message.dispatch",
              commandId: CommandId.make("cmd-probe-failed"),
              threadId: ThreadId.make("thread-normal"),
              messageId: MessageId.make("msg-pf"),
              text: "Should not hold on probe failure",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            },
            { managesProviders: true },
          );

          yield* Ref.set(providersRef, [staleProvider]);
          yield* ThreadMessageIntake.dispatchCommand(
            {
              type: "message.dispatch",
              commandId: CommandId.make("cmd-stale"),
              threadId: ThreadId.make("thread-normal"),
              messageId: MessageId.make("msg-stale"),
              text: "Should not hold on stale snapshot",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "mobile",
            },
            { managesProviders: true },
          );
          yield* Effect.yieldNow;
        }).pipe(Effect.provide(envLayer));

        assert.equal(captured.length, 2);
        assert.equal(
          captured[0]?.type === "message.dispatch" ? captured[0].holdForUsagePace : undefined,
          undefined,
        );
        assert.equal(
          captured[1]?.type === "message.dispatch" ? captured[1].holdForUsagePace : undefined,
          undefined,
        );
        assert.equal(yield* Ref.get(refreshes), 2);
      }),
  );
});

describe("UsagePaceQueueWorker", () => {
  it.effect(
    "releases pace-held runs in priority order with 5m cooldown + fresh usage and skips held worktrees",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(BASE_TIME_MS);
        const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>([
          makeProvider({ checkedAtMs: BASE_TIME_MS - 30_000, weeklyUsedPercent: 65 }),
        ]);
        const providerChanges = yield* Queue.unbounded<ReadonlyArray<ServerProvider>>();
        const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
        const worktreeHeldRef = yield* Ref.make<ReadonlySet<string>>(new Set(["thread-normal"]));
        const candidatesRef = yield* Ref.make<
          ReadonlyArray<ProjectionStore.ProjectionUsagePaceHeldRun>
        >([
          {
            threadId: ThreadId.make("thread-normal"),
            runId: RunId.make("run-normal"),
            priority: 0,
            providerInstanceId: INSTANCE_ID,
            model: "gpt-5.1-codex",
            queueOrder: 1,
            ordinal: 1,
            requestedAt: "2026-07-01T11:58:00.000Z",
          },
          {
            threadId: ThreadId.make("thread-low"),
            runId: RunId.make("run-low"),
            priority: -1,
            providerInstanceId: INSTANCE_ID,
            model: "gpt-5.1-codex",
            queueOrder: 1,
            ordinal: 1,
            requestedAt: "2026-07-01T11:55:00.000Z",
          },
        ]);
        const resumed = yield* Queue.unbounded<readonly [string, string, number]>();

        const workerLayer = UsagePaceQueueWorker.layer.pipe(
          Layer.provide(
            UsagePacePacer.layerWithActivity(() =>
              Effect.succeed({ activeCount: 1, latestCompletedAtMs: null }),
            ),
          ),
          Layer.provide(
            Layer.mergeAll(
              Scheduler.layer,
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getUsagePaceHeldRuns: () => Ref.get(candidatesRef),
              }),
              Layer.mock(ProviderRegistry)({
                getProviders: Ref.get(providersRef),
                refreshUsageLimits: () => Effect.void,
                streamChanges: Stream.fromQueue(providerChanges),
              }),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                dispatch: (command) =>
                  Effect.gen(function* () {
                    assert.equal(command.type, "queued-run.start");
                    if (command.type !== "queued-run.start") {
                      return { sequence: 1, storedEvents: [] } as never;
                    }
                    const nowMs = yield* Clock.currentTimeMillis;
                    yield* Ref.update(candidatesRef, (rows) =>
                      rows.filter((row) => row.runId !== command.runId),
                    );
                    yield* Queue.offer(resumed, [
                      command.threadId,
                      command.runId,
                      nowMs - BASE_TIME_MS,
                    ] as const);
                    return { sequence: 1, storedEvents: [] } as never;
                  }),
              }),
              Layer.mock(Orchestrator.OrchestratorV2)({
                streamDomainEvents: Stream.fromQueue(events),
              }),
              Layer.mock(ServerSettings.ServerSettingsService)({
                getSettings: Effect.succeed({
                  usagePaceGateEnabled: true,
                  usagePaceCaps: { high: null, normal: 10, low: 0 },
                } as never),
                streamChanges: Stream.never,
              }),
              Layer.mock(WorktreeSetupTracker.WorktreeSetupTracker)({
                workspaceIsHeld: (threadId) =>
                  Ref.get(worktreeHeldRef).pipe(Effect.map((held) => held.has(threadId))),
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          // Initially over pace (+15%) => nothing starts.
          yield* TestClock.adjust("20 seconds");
          assert.equal(yield* Queue.size(resumed), 0);

          // Drop usage to 55% (+5%, under Normal +10% but still over Low 0%).
          // Normal thread's worktree is still held, so nothing should start yet.
          const underNormal = makeProvider({
            checkedAtMs: BASE_TIME_MS + 20_000,
            weeklyUsedPercent: 55,
          });
          yield* Ref.set(providersRef, [underNormal]);
          yield* Queue.offer(providerChanges, [underNormal]);
          yield* TestClock.adjust("10 seconds");
          assert.equal(yield* Queue.size(resumed), 0);

          // Release worktree for Normal thread => Normal run starts on next sweep.
          yield* Ref.set(worktreeHeldRef, new Set());
          yield* Queue.offer(events, { type: "thread.metadata-updated" } as never);
          yield* TestClock.adjust("10 seconds");
          const [firstThread, firstRun] = yield* Queue.take(resumed);
          assert.equal(firstThread, "thread-normal");
          assert.equal(firstRun, "run-normal");

          // Drop usage to 45% (-5%, under Low 0%), but 5m cooldown has NOT elapsed yet.
          const underLowEarly = makeProvider({
            checkedAtMs: BASE_TIME_MS + 60_000,
            weeklyUsedPercent: 45,
          });
          yield* Ref.set(providersRef, [underLowEarly]);
          yield* Queue.offer(providerChanges, [underLowEarly]);
          yield* TestClock.adjust("4 minutes");
          assert.equal(yield* Queue.size(resumed), 0);

          // Advance past 5m cooldown with a fresh reading => Low run now starts!
          const underLowFresh = makeProvider({
            checkedAtMs: BASE_TIME_MS + 6 * 60_000,
            weeklyUsedPercent: 45,
          });
          yield* Ref.set(providersRef, [underLowFresh]);
          yield* Queue.offer(providerChanges, [underLowFresh]);
          yield* TestClock.adjust("2 minutes");
          const [secondThread, secondRun] = yield* Queue.take(resumed);
          assert.equal(secondThread, "thread-low");
          assert.equal(secondRun, "run-low");
        }).pipe(Effect.provide(workerLayer));
      }),
  );

  it.effect("idle sweeps skip SQL until a relevant orchestration event arrives", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(BASE_TIME_MS);
      const queries = yield* Queue.unbounded<number>();
      const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();

      const workerLayer = UsagePaceQueueWorker.layer.pipe(
        Layer.provide(UsagePacePacer.layer),
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getUsagePaceHeldRuns: () =>
                Clock.currentTimeMillis.pipe(
                  Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - BASE_TIME_MS)),
                  Effect.as([]),
                ),
            }),
            Layer.mock(ProviderRegistry)({
              getProviders: Effect.succeed([]),
              streamChanges: Stream.never,
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({}),
            Layer.mock(Orchestrator.OrchestratorV2)({
              streamDomainEvents: Stream.fromQueue(events),
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                usagePaceGateEnabled: true,
                usagePaceCaps: { high: null, normal: 10, low: 0 },
              } as never),
              streamChanges: Stream.never,
            }),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        assert.equal(yield* Queue.take(queries), 0);
        // Streaming assistant output does not trigger SQL reads.
        yield* Queue.offer(events, {
          type: "turn-item.updated",
          payload: { type: "assistant_message" },
        } as never);
        yield* TestClock.adjust("30 seconds");
        assert.equal(yield* Queue.size(queries), 0);

        // Creating a new run wakes the worker on the next 5s tick.
        yield* Queue.offer(events, { type: "run.created" } as never);
        yield* TestClock.adjust("5 seconds");
        assert.equal(yield* Queue.take(queries), 35_000);
      }).pipe(Effect.provide(workerLayer));
    }),
  );

  it.effect("backs off failed queued-run.start dispatches instead of spinning on every event", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(BASE_TIME_MS);
      const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const attempts = yield* Ref.make(0);
      const underPace = makeProvider({
        checkedAtMs: BASE_TIME_MS - 30_000,
        weeklyUsedPercent: 30,
      });

      const workerLayer = UsagePaceQueueWorker.layer.pipe(
        Layer.provide(
          UsagePacePacer.layerWithActivity(() =>
            Effect.succeed({ activeCount: 0, latestCompletedAtMs: null }),
          ),
        ),
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getUsagePaceHeldRuns: () =>
                Effect.succeed([
                  {
                    threadId: ThreadId.make("thread-failing"),
                    runId: RunId.make("run-failing"),
                    priority: 0,
                    providerInstanceId: INSTANCE_ID,
                    model: "gpt-5.1-codex",
                    queueOrder: 1,
                    ordinal: 1,
                    requestedAt: "2026-07-01T11:58:00.000Z",
                  },
                ]),
            }),
            Layer.mock(ProviderRegistry)({
              getProviders: Effect.succeed([underPace]),
              refreshUsageLimits: () => Effect.void,
              streamChanges: Stream.never,
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: () =>
                Ref.update(attempts, (n) => n + 1).pipe(
                  Effect.andThen(Effect.fail(new Error("usage limit holds queue") as never)),
                ),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              streamDomainEvents: Stream.fromQueue(events),
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                usagePaceGateEnabled: true,
                usagePaceCaps: { high: null, normal: 10, low: 0 },
              } as never),
              streamChanges: Stream.never,
            }),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        yield* TestClock.adjust("5 seconds");
        assert.equal(yield* Ref.get(attempts), 1);

        // Unrelated run.updated events during the 60s backoff must not spin-retry.
        yield* Queue.offer(events, { type: "run.updated" } as never);
        yield* TestClock.adjust("20 seconds");
        yield* Queue.offer(events, { type: "run.updated" } as never);
        yield* TestClock.adjust("20 seconds");
        assert.equal(yield* Ref.get(attempts), 1);

        // After 60s backoff elapses, it retries once.
        yield* TestClock.adjust("25 seconds");
        assert.equal(yield* Ref.get(attempts), 2);
      }).pipe(Effect.provide(workerLayer));
    }),
  );
});

describe("Orchestrator + ProjectionStore pace-held queue integration", () => {
  const adapter = {
    instanceId: INSTANCE_ID,
    driver: ProviderDriverKind.make("codex"),
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("Runs here never reach a provider"),
  } as ProviderAdapter.ProviderAdapter["Service"];

  const makeOrchestratorLayer = () => {
    const databaseLayer = SqlitePersistence.layerMemory;
    return ThreadManagement.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          databaseLayer,
          ProjectionStore.layer.pipe(
            Layer.provide(NodeCrypto.layerDigest),
            Layer.provide(databaseLayer),
          ),
          EventStore.layer.pipe(Layer.provide(databaseLayer)),
          EffectOutbox.layer.pipe(Layer.provide(databaseLayer)),
          ProviderReplayHarness.layerWithRegistry(
            { name: "usage-pace-queue" },
            ProviderAdapterRegistry.layerFromAdapters([adapter]),
            { databaseLayer, runEffectWorker: false },
          ),
        ),
      ),
      Layer.provideMerge(ServerSettings.layerTest()),
      Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(databaseLayer))),
    );
  };

  it.effect(
    "holds idle messages with queueHoldReason='usage_pace', starts one on queued-run.start, and clears reason on Stop",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const threadId = ThreadId.make("thread-pace-e2e");

        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-pace-e2e"),
          threadId,
          projectId: ProjectId.make("project-pace-e2e"),
          title: "Pace E2E",
          modelSelection: MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });

        // 1. Dispatch two messages with `holdForUsagePace: true` on an idle thread.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("dispatch-pace-1"),
          threadId,
          messageId: MessageId.make("msg-pace-1"),
          text: "First over-pace message",
          attachments: [],
          holdForUsagePace: true,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("dispatch-pace-2"),
          threadId,
          messageId: MessageId.make("msg-pace-2"),
          text: "Second over-pace message",
          attachments: [],
          holdForUsagePace: true,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "mobile",
        });

        const afterHold = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(afterHold.runs.length, 2);
        const [run1, run2] = afterHold.runs;
        assert.equal(run1?.status, "queued");
        assert.equal(run1?.queueHeld, true);
        assert.equal(run1?.queueHoldReason, "usage_pace");
        assert.equal(run2?.status, "queued");
        assert.equal(run2?.queueHeld, true);
        assert.equal(run2?.queueHoldReason, "usage_pace");

        // ProjectionStore returns ONLY the head queued run (run1) as eligible.
        const heldBeforeStart = yield* projections.getUsagePaceHeldRuns();
        assert.deepEqual(
          heldBeforeStart.map((entry) => entry.runId),
          [run1!.id],
        );

        // 2. User clicks Send now (`queued-run.start`) on run1 -> run1 starts, run2 stays pace-held!
        yield* orchestrator.dispatch({
          type: "queued-run.start",
          commandId: CommandId.make("send-now-run-1"),
          threadId,
          runId: run1!.id,
        });

        const afterSendNow = yield* orchestrator.getThreadProjection(threadId);
        const updatedRun1 = afterSendNow.runs.find((run) => run.id === run1!.id);
        const updatedRun2 = afterSendNow.runs.find((run) => run.id === run2!.id);
        assert.equal(updatedRun1?.status, "starting");
        assert.equal(updatedRun1?.queueHeld, false);
        assert.equal(updatedRun1?.queueHoldReason, undefined);
        assert.equal(updatedRun2?.status, "queued");
        assert.equal(updatedRun2?.queueHeld, true);
        assert.equal(updatedRun2?.queueHoldReason, "usage_pace");

        // Because run1 is active, ProjectionStore returns no runnable pace-held runs.
        assert.deepEqual(yield* projections.getUsagePaceHeldRuns(), []);

        // 3. User hits Stop while run1 is active -> upgrades run2 from pace-hold to stop-hold!
        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("stop-thread"),
          threadId,
        });

        const afterStop = yield* orchestrator.getThreadProjection(threadId);
        const stoppedRun2 = afterStop.runs.find((run) => run.id === run2!.id);
        assert.equal(stoppedRun2?.status, "queued");
        assert.equal(stoppedRun2?.queueHeld, true);
        assert.equal(stoppedRun2?.queueHoldReason, undefined);

        // UsagePaceQueueWorker must NOT see a stop-held run as a pace-held candidate.
        assert.deepEqual(yield* projections.getUsagePaceHeldRuns(), []);
      }).pipe(Effect.provide(makeOrchestratorLayer())),
  );

  it.effect(
    "converts stop-held runs to pace-held on an over-pace send, keeps later sends FIFO, and resumes on queue.resume",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const threadId = ThreadId.make("thread-stop-fifo");

        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-stop-fifo"),
          threadId,
          projectId: ProjectId.make("project-stop-fifo"),
          title: "Stop + FIFO",
          modelSelection: MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });

        // Start run1, queue run2 behind it, then Stop -> run2 is stop-held (no queueHoldReason).
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("start-1"),
          threadId,
          messageId: MessageId.make("msg-1"),
          text: "First",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("queue-2"),
          threadId,
          messageId: MessageId.make("msg-2"),
          text: "Second queued",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("stop-1"),
          threadId,
        });
        const afterStop = yield* orchestrator.getThreadProjection(threadId);
        const run2Stopped = afterStop.runs.find((run) => run.userMessageId === "msg-2");
        assert.equal(run2Stopped?.queueHeld, true);
        assert.equal(run2Stopped?.queueHoldReason, undefined);

        // User sends msg-3 while over pace -> run2 converts to usage_pace AND run3 is usage_pace.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("over-pace-3"),
          threadId,
          messageId: MessageId.make("msg-3"),
          text: "Third over pace",
          attachments: [],
          holdForUsagePace: true,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });

        const afterOverPace = yield* orchestrator.getThreadProjection(threadId);
        const run2Converted = afterOverPace.runs.find((run) => run.userMessageId === "msg-2");
        const run3Held = afterOverPace.runs.find((run) => run.userMessageId === "msg-3");
        assert.equal(run2Converted?.queueHeld, true);
        assert.equal(run2Converted?.queueHoldReason, "usage_pace");
        assert.equal(run3Held?.queueHeld, true);
        assert.equal(run3Held?.queueHoldReason, "usage_pace");

        // ProjectionStore now sees run2 (head of the converted queue) as eligible!
        assert.deepEqual(
          (yield* projections.getUsagePaceHeldRuns()).map((entry) => entry.runId),
          [run2Converted!.id],
        );

        // User sends msg-4 (under pace, no bypassUsagePace) -> queues in FIFO behind pace-held queue.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("under-pace-4"),
          threadId,
          messageId: MessageId.make("msg-4"),
          text: "Fourth under pace",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const afterFifo = yield* orchestrator.getThreadProjection(threadId);
        const run4Queued = afterFifo.runs.find((run) => run.userMessageId === "msg-4");
        assert.equal(run4Queued?.status, "queued");
        assert.equal(run4Queued?.queueHeld, true);
        assert.equal(run4Queued?.queueHoldReason, "usage_pace");

        // queue.resume clears all pace holds and starts the head run (run2).
        yield* orchestrator.dispatch({
          type: "queue.resume",
          commandId: CommandId.make("resume-all"),
          threadId,
        });
        const afterResume = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          afterResume.runs.find((run) => run.userMessageId === "msg-2")?.status,
          "starting",
        );
        assert.isFalse(
          afterResume.runs.some((run) => run.status === "queued" && run.queueHeld === true),
        );
        assert.isFalse(afterResume.runs.some((run) => run.queueHoldReason !== undefined));
      }).pipe(Effect.provide(makeOrchestratorLayer())),
  );

  it.effect("never pace-holds a steer parked for a starting run behind a pace-held queue", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread-parked-steer");

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-parked-steer"),
        threadId,
        projectId: ProjectId.make("project-parked-steer"),
        title: "Parked steer",
        modelSelection: MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      for (const index of [1, 2]) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`parked-steer-hold-${index}`),
          threadId,
          messageId: MessageId.make(`msg-parked-${index}`),
          text: `Held ${index}`,
          attachments: [],
          holdForUsagePace: true,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
      }
      const held = yield* orchestrator.getThreadProjection(threadId);
      const head = held.runs.find((run) => run.userMessageId === "msg-parked-1")!;
      yield* orchestrator.dispatch({
        type: "queued-run.start",
        commandId: CommandId.make("parked-steer-start-head"),
        threadId,
        runId: head.id,
      });
      const started = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(started.runs.find((run) => run.id === head.id)?.status, "starting");

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("parked-steer"),
        threadId,
        messageId: MessageId.make("msg-parked-steer"),
        text: "Steer the starting run",
        attachments: [],
        dispatchMode: { type: "steer_active", targetRunId: head.id },
        deliveryIntent: "steer",
        createdBy: "user",
        creationSource: "web",
      });

      const after = yield* orchestrator.getThreadProjection(threadId);
      const steer = after.runs.find((run) => run.userMessageId === "msg-parked-steer");
      assert.equal(steer?.steerWhenReadyRunId, head.id);
      assert.notEqual(steer?.queueHoldReason, "usage_pace");
      assert.notEqual(steer?.queueHeld, true);
      // The later message stays pace-held behind the run it was queued behind.
      const second = after.runs.find((run) => run.userMessageId === "msg-parked-2");
      assert.equal(second?.queueHoldReason, "usage_pace");
    }).pipe(Effect.provide(makeOrchestratorLayer())),
  );
});
