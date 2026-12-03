import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import * as ResetTriggerPacer from "./ResetTriggerPacer.ts";

it.effect("allows one start immediately and holds subsequent starts for 30 seconds", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const pacer = yield* ResetTriggerPacer.ResetTriggerPacer;

    const first = yield* pacer.tryAcquire;
    assert.isTrue(first.acquired);

    const blocked = yield* pacer.tryAcquire;
    assert.deepEqual(blocked, {
      acquired: false,
      nextAllowedAtMs: startMs + ResetTriggerPacer.RESET_TRIGGER_COOLDOWN_MS,
    });

    yield* TestClock.adjust("29 seconds");
    const stillBlocked = yield* pacer.tryAcquire;
    assert.deepEqual(stillBlocked, {
      acquired: false,
      nextAllowedAtMs: startMs + ResetTriggerPacer.RESET_TRIGGER_COOLDOWN_MS,
    });

    yield* TestClock.adjust("1 second");
    const second = yield* pacer.tryAcquire;
    assert.isTrue(second.acquired);

    const afterSecond = yield* pacer.tryAcquire;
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

    const first = yield* pacer.tryAcquire;
    assert.isTrue(first.acquired);
    if (!first.acquired) return;
    yield* pacer.release(first.token);

    const retry = yield* pacer.tryAcquire;
    assert.isTrue(retry.acquired);
    if (!retry.acquired) return;

    yield* TestClock.adjust("30 seconds");
    const next = yield* pacer.tryAcquire;
    assert.isTrue(next.acquired);

    // A stale release from an earlier slot must not clear the newer cooldown.
    yield* pacer.release(retry.token);
    const blocked = yield* pacer.tryAcquire;
    assert.deepEqual(blocked, {
      acquired: false,
      nextAllowedAtMs: startMs + ResetTriggerPacer.RESET_TRIGGER_COOLDOWN_MS * 2,
    });
  }).pipe(Effect.provide(ResetTriggerPacer.layer)),
);
