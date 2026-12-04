import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import * as ResetTriggerPacer from "./ResetTriggerPacer.ts";

it.effect("allows one start immediately and holds subsequent starts for 30 seconds", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const pacer = yield* ResetTriggerPacer.ResetTriggerPacer;

    const first = yield* pacer.tryAcquire("auto-resume", 0);
    assert.isTrue(first.acquired);

    const blocked = yield* pacer.tryAcquire("auto-resume", 0);
    assert.deepEqual(blocked, {
      acquired: false,
      nextAllowedAtMs: startMs + ResetTriggerPacer.RESET_TRIGGER_COOLDOWN_MS,
    });

    yield* TestClock.adjust("29 seconds");
    const stillBlocked = yield* pacer.tryAcquire("auto-resume", 0);
    assert.deepEqual(stillBlocked, {
      acquired: false,
      nextAllowedAtMs: startMs + ResetTriggerPacer.RESET_TRIGGER_COOLDOWN_MS,
    });

    yield* TestClock.adjust("1 second");
    const second = yield* pacer.tryAcquire("auto-resume", 0);
    assert.isTrue(second.acquired);

    const afterSecond = yield* pacer.tryAcquire("auto-resume", 0);
    assert.deepEqual(afterSecond, {
      acquired: false,
      nextAllowedAtMs: startMs + ResetTriggerPacer.RESET_TRIGGER_COOLDOWN_MS * 2,
    });
  }).pipe(Effect.provide(ResetTriggerPacer.layer)),
);

it.effect("releasing an unused slot reopens the gate without clobbering a later slot", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const pacer = yield* ResetTriggerPacer.ResetTriggerPacer;

    const first = yield* pacer.tryAcquire("auto-resume", 0);
    assert.isTrue(first.acquired);
    if (!first.acquired) return;
    yield* pacer.release(first.token);

    const retry = yield* pacer.tryAcquire("auto-resume", 0);
    assert.isTrue(retry.acquired);
    if (!retry.acquired) return;

    yield* TestClock.adjust("30 seconds");
    const next = yield* pacer.tryAcquire("auto-resume", 0);
    assert.isTrue(next.acquired);

    // A stale release from an earlier slot must not clear the newer cooldown.
    yield* pacer.release(retry.token);
    const blocked = yield* pacer.tryAcquire("auto-resume", 0);
    assert.deepEqual(blocked, {
      acquired: false,
      nextAllowedAtMs: startMs + ResetTriggerPacer.RESET_TRIGGER_COOLDOWN_MS * 2,
    });
  }).pipe(Effect.provide(ResetTriggerPacer.layer)),
);

it.effect(
  "yields an open slot to another source waiting with higher priority until cleared or stale",
  () =>
    Effect.gen(function* () {
      const startMs = Date.parse("2026-07-01T09:00:00.000Z");
      yield* TestClock.setTime(startMs);
      const pacer = yield* ResetTriggerPacer.ResetTriggerPacer;

      yield* pacer.setWaitingPriority("queued-messages", 2);

      const yielded = yield* pacer.tryAcquire("auto-resume", 0);
      assert.deepEqual(yielded, { acquired: false, nextAllowedAtMs: startMs + 5_000 });

      // Higher-priority source takes the slot even if another source has equal or lower priority.
      const won = yield* pacer.tryAcquire("queued-messages", 2);
      assert.isTrue(won.acquired);

      yield* pacer.setWaitingPriority("queued-messages", null);
      yield* TestClock.adjust("30 seconds");
      const afterClear = yield* pacer.tryAcquire("auto-resume", 0);
      assert.isTrue(afterClear.acquired);

      // A stale waiting entry cannot hold off another source indefinitely.
      yield* TestClock.adjust("30 seconds");
      yield* pacer.setWaitingPriority("queued-messages", 5);
      yield* TestClock.adjust("61 seconds");
      const afterExpiry = yield* pacer.tryAcquire("auto-resume", 0);
      assert.isTrue(afterExpiry.acquired);
    }).pipe(Effect.provide(ResetTriggerPacer.layer)),
);
