import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_USAGE_PACE_CAPS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsagePacePacer from "./UsagePacePacer.ts";

const START_MS = Date.parse("2026-07-08T12:00:00.000Z");
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const INSTANCE_ID = ProviderInstanceId.make("claude-main");

function makeProvider(limits: ServerProviderUsageLimits | undefined): ServerProvider {
  return {
    instanceId: INSTANCE_ID,
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", email: "user@example.com" },
    ...(limits === undefined ? {} : { usageLimits: limits }),
  } as unknown as ServerProvider;
}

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

const makeHarness = (options: {
  readonly providers: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly activity: Ref.Ref<UsagePacePacer.AccountRunActivity>;
  readonly refreshes: Ref.Ref<number>;
  readonly providerRefreshes?: Ref.Ref<number>;
  readonly settings?: Partial<{
    readonly usagePaceGateEnabled: boolean;
    readonly usagePaceCaps: typeof DEFAULT_USAGE_PACE_CAPS;
  }>;
}) =>
  UsagePacePacer.layerWithActivity(() => Ref.get(options.activity)).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderRegistry)({
          getProviders: Ref.get(options.providers),
          streamChanges: Stream.never,
          refreshUsageLimits: () => Ref.update(options.refreshes, (n) => n + 1),
          refreshInstance: () =>
            options.providerRefreshes
              ? Ref.update(options.providerRefreshes, (n) => n + 1).pipe(Effect.as([]))
              : Effect.succeed([]),
        }),
        ServerSettings.layerTest({
          usagePaceGateEnabled: options.settings?.usagePaceGateEnabled ?? true,
          usagePaceCaps: options.settings?.usagePaceCaps ?? DEFAULT_USAGE_PACE_CAPS,
        }),
      ),
    ),
  );

it.effect(
  "enforces 5-minute cooldown while runs are active and requires a fresh usage read after",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START_MS);
      const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
        makeProvider(makeLimits(START_MS - 30_000, 20, 20)),
      ]);
      const activity = yield* Ref.make<UsagePacePacer.AccountRunActivity>({
        activeCount: 1,
        latestCompletedAtMs: null,
      });
      const refreshes = yield* Ref.make(0);

      yield* Effect.gen(function* () {
        const pacer = yield* UsagePacePacer.UsagePacePacer;
        // First low-priority start succeeds immediately.
        const first = yield* pacer.tryAcquire({
          source: "queued-messages",
          instanceId: INSTANCE_ID,
          priority: -1,
        });
        assert.isTrue(first.acquired);

        // Immediate second start is blocked by 5-minute cooldown while a run is active.
        const duringCooldown = yield* pacer.tryAcquire({
          source: "queued-messages",
          instanceId: INSTANCE_ID,
          priority: -1,
        });
        assert.isFalse(duringCooldown.acquired);
        if (!duringCooldown.acquired) {
          assert.strictEqual(duringCooldown.reason, "cooldown");
        }

        // After 5 minutes with no newer usage reading, it requests a refresh and stays held.
        yield* TestClock.adjust("5 minutes");
        const awaitingFresh = yield* pacer.tryAcquire({
          source: "queued-messages",
          instanceId: INSTANCE_ID,
          priority: -1,
        });
        assert.isFalse(awaitingFresh.acquired);
        if (!awaitingFresh.acquired) {
          assert.strictEqual(awaitingFresh.reason, "awaiting-fresh-usage");
        }
        yield* Effect.yieldNow;
        assert.strictEqual(yield* Ref.get(refreshes), 1);

        // Once a fresh reading arrives after START_MS and is still under pace, the next start succeeds.
        yield* Ref.set(providers, [makeProvider(makeLimits(START_MS + 5 * 60_000, 30, 30))]);
        const second = yield* pacer.tryAcquire({
          source: "queued-messages",
          instanceId: INSTANCE_ID,
          priority: -1,
        });
        assert.isTrue(second.acquired);
      }).pipe(Effect.provide(makeHarness({ providers, activity, refreshes })));
    }),
);

it.effect("releases early when all runs finish and a fresh post-completion usage read lands", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START_MS);
    const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
      makeProvider(makeLimits(START_MS - 30_000, 20, 20)),
    ]);
    const activity = yield* Ref.make<UsagePacePacer.AccountRunActivity>({
      activeCount: 1,
      latestCompletedAtMs: null,
    });
    const refreshes = yield* Ref.make(0);

    yield* Effect.gen(function* () {
      const pacer = yield* UsagePacePacer.UsagePacePacer;
      const first = yield* pacer.tryAcquire({
        source: "queued-messages",
        instanceId: INSTANCE_ID,
        priority: -1,
      });
      assert.isTrue(first.acquired);

      // Run finishes at +1 minute; all runs are now settled.
      yield* TestClock.adjust("1 minute");
      yield* Ref.set(activity, {
        activeCount: 0,
        latestCompletedAtMs: START_MS + 60_000,
      });

      // Still needs a usage reading strictly newer than completion (+1m), triggering a refresh.
      const beforeRefresh = yield* pacer.tryAcquire({
        source: "queued-messages",
        instanceId: INSTANCE_ID,
        priority: -1,
      });
      assert.isFalse(beforeRefresh.acquired);
      if (!beforeRefresh.acquired) {
        assert.strictEqual(beforeRefresh.reason, "awaiting-fresh-usage");
      }
      yield* Effect.yieldNow;
      assert.strictEqual(yield* Ref.get(refreshes), 1);

      // A reading from +30s (before completion) is still not fresh enough.
      yield* Ref.set(providers, [makeProvider(makeLimits(START_MS + 30_000, 22, 22))]);
      const preCompletionRead = yield* pacer.tryAcquire({
        source: "queued-messages",
        instanceId: INSTANCE_ID,
        priority: -1,
      });
      assert.isFalse(preCompletionRead.acquired);

      // A reading from +65s (after completion) releases the next start before the 5m mark.
      yield* Ref.set(providers, [makeProvider(makeLimits(START_MS + 65_000, 25, 25))]);
      const released = yield* pacer.tryAcquire({
        source: "queued-messages",
        instanceId: INSTANCE_ID,
        priority: -1,
      });
      assert.isTrue(released.acquired);
    }).pipe(Effect.provide(makeHarness({ providers, activity, refreshes })));
  }),
);

it.effect("near the cap, waits for running work to finish rather than for the cooldown", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START_MS);
    const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
      makeProvider(makeLimits(START_MS - 30_000, 56, 20)),
    ]);
    const activity = yield* Ref.make<UsagePacePacer.AccountRunActivity>({
      activeCount: 1,
      latestCompletedAtMs: null,
    });
    const refreshes = yield* Ref.make(0);

    yield* Effect.gen(function* () {
      const pacer = yield* UsagePacePacer.UsagePacePacer;
      const acquire = pacer.tryAcquire({
        source: "queued-messages",
        instanceId: INSTANCE_ID,
        priority: 0,
      });
      assert.isTrue((yield* acquire).acquired);

      // Cooldown over and a fresh reading under the cap, but within 2 points of it.
      yield* TestClock.adjust("5 minutes");
      yield* Ref.set(providers, [makeProvider(makeLimits(START_MS + 5 * 60_000, 57, 20))]);
      const nearCap = yield* acquire;
      assert.isFalse(nearCap.acquired);
      if (!nearCap.acquired) {
        assert.strictEqual(nearCap.reason, "cooldown");
      }

      yield* TestClock.adjust("1 minute");
      yield* Ref.set(activity, { activeCount: 0, latestCompletedAtMs: START_MS + 5.5 * 60_000 });
      yield* Ref.set(providers, [makeProvider(makeLimits(START_MS + 6 * 60_000, 57, 20))]);
      assert.isTrue((yield* acquire).acquired);
    }).pipe(Effect.provide(makeHarness({ providers, activity, refreshes })));
  }),
);

it.effect("never releases on probe failure and restores state when a slot is released", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START_MS);
    const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
      makeProvider({
        checkedAt: iso(START_MS),
        windows: [],
        unavailable: { reason: "probeFailed" },
      }),
    ]);
    const activity = yield* Ref.make<UsagePacePacer.AccountRunActivity>({
      activeCount: 0,
      latestCompletedAtMs: null,
    });
    const refreshes = yield* Ref.make(0);

    yield* Effect.gen(function* () {
      const pacer = yield* UsagePacePacer.UsagePacePacer;
      // High priority bypasses even when probe failed.
      const high = yield* pacer.tryAcquire({
        source: "queued-messages",
        instanceId: INSTANCE_ID,
        priority: 1,
      });
      assert.isTrue(high.acquired);
      assert.isNull(high.token);

      // Low and normal stay held on probe failure.
      const low = yield* pacer.tryAcquire({
        source: "queued-messages",
        instanceId: INSTANCE_ID,
        priority: -1,
      });
      assert.isFalse(low.acquired);
      if (!low.acquired) {
        assert.strictEqual(low.reason, "usage-unavailable");
      }

      // Recover usage limits, acquire, release (e.g. failed dispatch), then immediately re-acquire.
      yield* Ref.set(providers, [makeProvider(makeLimits(START_MS, 20, 20))]);
      const acquired = yield* pacer.tryAcquire({
        source: "queued-messages",
        instanceId: INSTANCE_ID,
        priority: -1,
      });
      assert.isTrue(acquired.acquired);
      if (acquired.acquired && acquired.token !== null) {
        yield* pacer.release(acquired.token);
      }
      const reacquired = yield* pacer.tryAcquire({
        source: "queued-messages",
        instanceId: INSTANCE_ID,
        priority: -1,
      });
      assert.isTrue(reacquired.acquired);
    }).pipe(Effect.provide(makeHarness({ providers, activity, refreshes })));
  }),
);

it.effect(
  "recordStart enforces cooldown after an override and contention helper excludes over-pace",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START_MS);
      const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([
        makeProvider(makeLimits(START_MS - 30_000, 20, 20)),
      ]);
      const activity = yield* Ref.make<UsagePacePacer.AccountRunActivity>({
        activeCount: 1,
        latestCompletedAtMs: null,
      });
      const refreshes = yield* Ref.make(0);

      assert.isFalse(UsagePacePacer.isAccountContentionDeferral("over-pace"));
      assert.isFalse(UsagePacePacer.isAccountContentionDeferral("usage-unavailable"));
      assert.isFalse(UsagePacePacer.isAccountContentionDeferral("usage-stale"));
      assert.isTrue(UsagePacePacer.isAccountContentionDeferral("cooldown"));
      assert.isTrue(UsagePacePacer.isAccountContentionDeferral("awaiting-fresh-usage"));
      assert.isTrue(UsagePacePacer.isAccountContentionDeferral("priority-yield"));

      yield* Effect.gen(function* () {
        const pacer = yield* UsagePacePacer.UsagePacePacer;
        yield* pacer.recordStart(INSTANCE_ID);
        const immediate = yield* pacer.tryAcquire({
          source: "queued-messages",
          instanceId: INSTANCE_ID,
          priority: -1,
        });
        assert.isFalse(immediate.acquired);
        if (!immediate.acquired) {
          assert.strictEqual(immediate.reason, "cooldown");
        }
      }).pipe(Effect.provide(makeHarness({ providers, activity, refreshes })));
    }),
);

it.effect(
  "holds unauthenticated providers and halts after a recent account provider failure until refreshed",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START_MS);
      const signedOut: ServerProvider = {
        ...makeProvider(makeLimits(START_MS - 30_000, 10, 10)),
        status: "error",
        auth: { status: "unauthenticated" },
      } as unknown as ServerProvider;
      const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([signedOut]);
      const activity = yield* Ref.make<UsagePacePacer.AccountRunActivity>({
        activeCount: 0,
        latestCompletedAtMs: null,
        latestProviderFailureAtMs: null,
      });
      const refreshes = yield* Ref.make(0);
      const providerRefreshes = yield* Ref.make(0);

      yield* Effect.gen(function* () {
        const pacer = yield* UsagePacePacer.UsagePacePacer;
        // High priority is also held while unauthenticated, triggering a full provider status refresh.
        const whileSignedOut = yield* pacer.tryAcquire({
          source: "queued-messages",
          instanceId: INSTANCE_ID,
          priority: 1,
        });
        assert.isFalse(whileSignedOut.acquired);
        if (!whileSignedOut.acquired) {
          assert.strictEqual(whileSignedOut.reason, "provider-unauthenticated");
        }
        yield* Effect.yieldNow;
        assert.strictEqual(yield* Ref.get(providerRefreshes), 1);

        // Provider looks ready again, but a canary run failed with a provider/auth error at START_MS.
        yield* Ref.set(providers, [makeProvider(makeLimits(START_MS - 30_000, 10, 10))]);
        yield* Ref.set(activity, {
          activeCount: 0,
          latestCompletedAtMs: START_MS,
          latestProviderFailureAtMs: START_MS,
        });
        const afterFailure = yield* pacer.tryAcquire({
          source: "queued-messages",
          instanceId: INSTANCE_ID,
          priority: 1,
        });
        assert.isFalse(afterFailure.acquired);
        if (!afterFailure.acquired) {
          assert.strictEqual(afterFailure.reason, "provider-error-backoff");
        }
        yield* Effect.yieldNow;
        assert.strictEqual(yield* Ref.get(refreshes), 1);

        // Once a fresh usage reading succeeds AFTER the failure, starts resume automatically.
        yield* Ref.set(providers, [makeProvider(makeLimits(START_MS + 10_000, 10, 10))]);
        const recovered = yield* pacer.tryAcquire({
          source: "queued-messages",
          instanceId: INSTANCE_ID,
          priority: 1,
        });
        assert.isTrue(recovered.acquired);
      }).pipe(Effect.provide(makeHarness({ providers, activity, refreshes, providerRefreshes })));
    }),
);
