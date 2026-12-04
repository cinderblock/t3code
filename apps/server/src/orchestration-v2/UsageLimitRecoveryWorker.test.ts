import { assert, describe, it } from "@effect/vitest";
import { RunId, ThreadId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as ResetTriggerPacer from "../scheduling/ResetTriggerPacer.ts";
import * as UsagePacePacer from "../scheduling/UsagePacePacer.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand, observeLimitLift } from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(UsagePacePacer.layer),
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          ResetTriggerPacer.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
            getLimitLiftWatches: () => Effect.succeed([]),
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
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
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
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(UsagePacePacer.layer),
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          ResetTriggerPacer.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () => Ref.get(pending),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
            getLimitLiftWatches: () => Effect.succeed([]),
          }),
          Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([]),
            streamChanges: Stream.never,
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) =>
              Effect.gen(function* () {
                assert.equal(command.type, "message.dispatch");
                if (command.type !== "message.dispatch") {
                  return { sequence: 1, storedEvents: [] } as never;
                }
                const elapsedMs = (yield* Clock.currentTimeMillis) - startMs;
                yield* Ref.update(pending, (rows) =>
                  rows.filter((row) => row.id !== command.threadId),
                );
                yield* Queue.offer(resumed, [command.threadId, elapsedMs] as const);
                return { sequence: 1, storedEvents: [] } as never;
              }),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.never,
            autoArmLimitRecovery: (input) =>
              Effect.gen(function* () {
                const elapsedMs = (yield* Clock.currentTimeMillis) - startMs;
                yield* Ref.update(pending, (rows) =>
                  rows.filter((row) => row.id !== input.threadId),
                );
                yield* Queue.offer(armed, [input.threadId, elapsedMs] as const);
                return { sequence: 1, storedEvents: [] } as never;
              }),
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
    }).pipe(Effect.provide(layer));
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
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(UsagePacePacer.layer),
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          ResetTriggerPacer.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () => Ref.get(pending),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
            getLimitLiftWatches: () => Effect.succeed([]),
          }),
          Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([]),
            streamChanges: Stream.never,
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) =>
              Effect.gen(function* () {
                assert.equal(command.type, "message.dispatch");
                if (command.type !== "message.dispatch") {
                  return { sequence: 1, storedEvents: [] } as never;
                }
                if (command.threadId === ThreadId.make("thread:broken")) {
                  return yield* Effect.die("dispatch failed");
                }
                const elapsedMs = (yield* Clock.currentTimeMillis) - startMs;
                yield* Ref.update(pending, (rows) =>
                  rows.filter((row) => row.id !== command.threadId),
                );
                yield* Queue.offer(resumed, [command.threadId, elapsedMs] as const);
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
      assert.deepEqual(yield* Queue.take(resumed), ["thread:healthy", 0]);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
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

  it("arms a reset that is exactly 24 hours overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("does not arm a reset that is 24 hours and 1ms overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS + 1);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
  });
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
