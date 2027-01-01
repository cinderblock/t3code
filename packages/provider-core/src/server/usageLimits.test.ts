import { describe, expect, it } from "vite-plus/test";

import {
  applyUsageLimitsUpdate,
  carryUsageRestarts,
  holdUsageRoundingDips,
  restartUsagePace,
  resolveUsageLimitsAfterProbe,
} from "./usageLimits.ts";

const checkedAt = "2026-09-03T12:00:00.000Z";
const session = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;
const weekly = {
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 20,
  windowDurationMins: 10_080,
} as const;
const published = { checkedAt, windows: [session, weekly] };

describe("applyUsageLimitsUpdate", () => {
  it("returns the published object itself when no window moved", () => {
    const next = applyUsageLimitsUpdate({
      previous: published,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: {
        windows: [
          { ...weekly },
          { id: "five_hour", kind: "session", label: "Session", usedPercent: 40 },
        ],
      },
    });
    expect(next).toBe(published);
    expect(
      applyUsageLimitsUpdate({
        previous: published,
        checkedAt,
        update: { windows: [{ ...weekly, overageAllowed: true }] },
      })?.windows.find((window) => window.id === weekly.id)?.overageAllowed,
    ).toBe(true);
    const scoped = { checkedAt, windows: [{ ...weekly, modelIds: ["opencode/a"] }] };
    const providerScoped = { checkedAt, windows: [{ ...weekly, providerIds: ["opencode"] }] };
    expect(
      applyUsageLimitsUpdate({
        previous: providerScoped,
        checkedAt,
        update: { windows: [{ ...weekly, providerIds: ["console-custom"] }] },
      })?.windows[0]?.providerIds,
    ).toEqual(["console-custom"]);
    expect(
      applyUsageLimitsUpdate({
        previous: scoped,
        checkedAt,
        update: { windows: [{ ...weekly, modelIds: ["opencode/a"] }] },
      }),
    ).toBe(scoped);
    expect(
      applyUsageLimitsUpdate({
        previous: scoped,
        checkedAt,
        update: { windows: [{ ...weekly, modelIds: ["opencode/b"] }] },
      })?.windows[0]?.modelIds,
    ).toEqual(["opencode/b"]);
  });

  it("upserts by id and keeps the reset a percent-only update omits", () => {
    const next = applyUsageLimitsUpdate({
      previous: published,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: {
        windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 55 }],
      },
    });
    expect(next).not.toBe(published);
    expect(next).toEqual({
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [{ ...session, usedPercent: 55 }, weekly],
    });
  });
});

describe("resolveUsageLimitsAfterProbe", () => {
  it("uses read order for windows while taking metadata from the successful probe", () => {
    const live = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [
        { ...session, usedPercent: 95 },
        { ...weekly, usedPercent: 70 },
      ],
      resetCredits: { availableCount: 2 },
      externalUsage: { label: "Old dashboard", url: "https://example.com/old" },
    };
    const probed = {
      ...published,
      windows: [{ ...session, usedPercent: 0 }],
      resetCredits: { availableCount: 1 },
      externalUsage: { label: "Usage dashboard", url: "https://example.com/usage" },
    };

    expect(resolveUsageLimitsAfterProbe({ published: live, probed })).toEqual({
      ...probed,
      checkedAt: live.checkedAt,
      windows: live.windows,
    });

    const sameTime = { ...probed, checkedAt: live.checkedAt };
    const newer = { ...probed, checkedAt: "2026-09-03T12:00:06.000Z" };
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: sameTime })).toEqual(sameTime);
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: newer })).toEqual(newer);
  });

  it("keeps the last good windows or a bare unsupported through a failed probe", () => {
    const failed = { checkedAt, windows: [], unavailable: { reason: "probeFailed" as const } };
    const unsupported = { checkedAt, windows: [], unavailable: { reason: "unsupported" as const } };
    expect(resolveUsageLimitsAfterProbe({ published, probed: failed })).toBe(published);
    expect(resolveUsageLimitsAfterProbe({ published, probed: unsupported })).toBe(unsupported);
    expect(resolveUsageLimitsAfterProbe({ published: undefined, probed: failed })).toBe(failed);
    expect(resolveUsageLimitsAfterProbe({ published: unsupported, probed: failed })).toBe(
      unsupported,
    );
    const signIn = {
      ...unsupported,
      unavailable: { ...unsupported.unavailable, message: "Sign in" },
    };
    expect(resolveUsageLimitsAfterProbe({ published: signIn, probed: failed })).toBe(failed);
  });

  it("does not let a cached read older than a turn update roll its windows back", () => {
    const cachedRead = {
      checkedAt: "2026-09-03T11:58:00.000Z",
      windows: [{ ...session, usedPercent: 35 }, weekly],
      resetCredits: { availableCount: 1 },
    };
    const afterTurn = {
      checkedAt: "2026-09-03T12:00:00.000Z",
      windows: [{ ...session, usedPercent: 42 }, weekly],
    };
    expect(resolveUsageLimitsAfterProbe({ published: afterTurn, probed: cachedRead })).toEqual({
      checkedAt: afterTurn.checkedAt,
      windows: afterTurn.windows,
      resetCredits: { availableCount: 1 },
    });
    // A read newer than the published snapshot replaces it outright.
    expect(resolveUsageLimitsAfterProbe({ published: cachedRead, probed: afterTurn })).toBe(
      afterTurn,
    );
  });
});

describe("carryUsageRestarts", () => {
  const resetsAt = "2026-11-20T10:00:00.000Z";
  const limits = (checkedAt: string, usedPercent: number, at = resetsAt) => ({
    checkedAt,
    windows: [{ ...weekly, usedPercent, resetsAt: at }],
  });

  it("marks a drop to zero under the same reset, carries it, and drops it at rollover", () => {
    const spent = limits("2026-11-16T02:15:00.000Z", 100, "2026-11-20T09:59:59.500Z");
    const reset = carryUsageRestarts(spent, limits("2026-11-16T02:22:00.000Z", 0));
    expect(reset.windows[0]?.restartedAt).toBe("2026-11-16T02:22:00.000Z");

    const later = carryUsageRestarts(reset, limits("2026-11-17T00:00:00.000Z", 30));
    expect(later.windows[0]?.restartedAt).toBe("2026-11-16T02:22:00.000Z");

    const rolled = limits("2026-11-20T10:05:00.000Z", 0, "2026-11-27T10:00:00.000Z");
    expect(carryUsageRestarts(later, rolled)).toBe(rolled);
  });

  it("ignores a partial drop, such as another account's read", () => {
    const next = limits("2026-11-14T04:05:00.000Z", 40);
    expect(carryUsageRestarts(limits("2026-11-14T04:00:00.000Z", 80), next)).toBe(next);
  });

  it("carries a pace start until rollover, or until usage falls below it", () => {
    const paceStart = { at: "2026-11-17T00:00:00.000Z", usedPercent: 79 };
    const started = restartUsagePace(limits("2026-11-17T00:00:00.000Z", 79), null);
    expect(started.windows[0]?.paceStart).toEqual(paceStart);
    const carried = carryUsageRestarts(started, limits("2026-11-17T01:00:00.000Z", 81));
    expect(carried.windows[0]?.paceStart).toEqual(paceStart);

    for (const next of [
      limits("2026-11-17T02:00:00.000Z", 0),
      limits("2026-11-17T02:00:00.000Z", 40),
      limits("2026-11-20T10:05:00.000Z", 85, "2026-11-27T10:00:00.000Z"),
    ]) {
      expect(carryUsageRestarts(carried, next).windows[0]?.paceStart).toBeUndefined();
    }

    const ungated = restartUsagePace(carried, { usagePaceGateEnabled: false });
    expect(ungated.windows[0]?.paceStart).toBeUndefined();
  });
});

describe("holdUsageRoundingDips", () => {
  const limits = (usedPercent: number, resetsAt = "2026-12-18T10:00:00.000Z") => ({
    checkedAt: "2026-12-16T16:34:53.307Z",
    windows: [{ ...weekly, usedPercent, resetsAt }],
  });

  it("keeps the higher of two sources a point apart under the same reset", () => {
    const held = holdUsageRoundingDips(limits(86, "2026-12-18T09:59:59.914Z"), limits(85));
    expect(held.windows[0]?.usedPercent).toBe(86);
  });

  it("passes rises, resets, account switches, and rollovers through", () => {
    for (const [before, next] of [
      [limits(85), limits(86)],
      [limits(100), limits(0)],
      [limits(73), limits(33)],
      [limits(86), limits(85, "2026-12-25T10:00:00.000Z")],
    ] as const) {
      expect(holdUsageRoundingDips(before, next)).toBe(next);
    }
  });
});
