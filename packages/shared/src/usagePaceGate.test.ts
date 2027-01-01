import { describe, expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_USAGE_PACE_CAPS } from "@t3tools/contracts/settings";

import {
  evaluateUsagePaceGate,
  paceCapForPriority,
  priorityGroupForPace,
  resolvePaceAccount,
  USAGE_PACE_MAX_AGE_MS,
} from "./usagePaceGate.ts";

const NOW = Date.parse("2026-07-08T12:00:00.000Z");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

function makeWindow(
  overrides: Partial<ServerProviderUsageWindow> & {
    readonly id: string;
    readonly kind: ServerProviderUsageWindow["kind"];
  },
): ServerProviderUsageWindow {
  const durationMins =
    overrides.windowDurationMins ??
    (overrides.kind === "session" ? 300 : overrides.kind === "weekly" ? 7 * 24 * 60 : 30 * 24 * 60);
  return {
    label:
      overrides.kind === "session" ? "Session" : overrides.kind === "weekly" ? "Weekly" : "Monthly",
    usedPercent: 0,
    windowDurationMins: durationMins,
    resetsAt: iso(NOW + (durationMins * 60_000) / 2),
    ...overrides,
  };
}

function makeProvider(overrides: {
  readonly instanceId?: string;
  readonly driver?: string;
  readonly email?: string;
  readonly usageLimits?: ServerProviderUsageLimits | undefined;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(overrides.instanceId ?? "claude-main"),
    driver: ProviderDriverKind.make(overrides.driver ?? "claudeAgent"),
    enabled: true,
    installed: true,
    status: "ready",
    auth: {
      status: "authenticated",
      ...(overrides.email ? { email: overrides.email } : {}),
    },
    ...(overrides.usageLimits === undefined ? {} : { usageLimits: overrides.usageLimits }),
  } as unknown as ServerProvider;
}

// No drain lead, so even pace is exactly elapsed time in these cases.
const DEFAULT_SETTINGS = {
  usagePaceGateEnabled: true,
  usagePaceCaps: DEFAULT_USAGE_PACE_CAPS,
  usagePaceDrainMinutes: 0,
};

describe("usagePaceGate", () => {
  it("maps priorities to groups and default caps (high=unlimited, normal=+15%, low=0%)", () => {
    expect(priorityGroupForPace(1)).toBe("high");
    expect(priorityGroupForPace(null)).toBe("normal");
    expect(priorityGroupForPace(0)).toBe("normal");
    expect(priorityGroupForPace(-1)).toBe("low");

    expect(paceCapForPriority(1, DEFAULT_SETTINGS)).toBeNull();
    expect(paceCapForPriority(null, DEFAULT_SETTINGS)).toBe(15);
    expect(paceCapForPriority(-1, DEFAULT_SETTINGS)).toBe(0);
    expect(paceCapForPriority(-1, { ...DEFAULT_SETTINGS, usagePaceGateEnabled: false })).toBeNull();
  });

  it("allows high priority even when heavily ahead of pace or when probes fail", () => {
    const provider = makeProvider({
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [],
        unavailable: { reason: "probeFailed" },
      },
    });
    expect(
      evaluateUsagePaceGate({
        providers: [provider],
        instanceId: "claude-main",
        priority: 1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    ).toEqual({ status: "allow", reason: "unlimited" });
  });

  it("enforces both weekly/monthly and 5-hour session windows per priority cap", () => {
    // Both windows are halfway through -> expected = 50%.
    const provider = makeProvider({
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [
          makeWindow({ id: "five_hour", kind: "session", usedPercent: 55 }),
          makeWindow({ id: "seven_day", kind: "weekly", usedPercent: 40 }),
        ],
      },
    });
    // Low (0% cap): held because 5-hour session is 55% > 50% even though weekly is 40% <= 50%.
    const low = evaluateUsagePaceGate({
      providers: [provider],
      instanceId: "claude-main",
      priority: -1,
      nowMs: NOW,
      settings: DEFAULT_SETTINGS,
    });
    expect(low.status).toBe("hold");
    if (low.status === "hold" && low.reason === "over-pace") {
      expect(low.blockingWindow.id).toBe("five_hour");
      expect(low.blockingWindow.usedPercent).toBe(55);
      expect(low.blockingWindow.expectedPercent).toBeCloseTo(50);
      expect(low.blockingWindow.allowedPercent).toBeCloseTo(50);
    }

    // Normal (+15% of what pace has left): allowed because 55% and 40% <= 57.5%.
    const normal = evaluateUsagePaceGate({
      providers: [provider],
      instanceId: "claude-main",
      priority: null,
      nowMs: NOW,
      settings: DEFAULT_SETTINGS,
    });
    expect(normal).toEqual({
      status: "allow",
      reason: "under-pace",
      checkedAtMs: NOW - 60_000,
      headroomPercent: 2.5,
    });
  });

  it("holds normal priority when either window exceeds its allowance", () => {
    const provider = makeProvider({
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [
          makeWindow({ id: "five_hour", kind: "session", usedPercent: 30 }),
          makeWindow({ id: "seven_day", kind: "weekly", usedPercent: 62 }),
        ],
      },
    });
    const decision = evaluateUsagePaceGate({
      providers: [provider],
      instanceId: "claude-main",
      priority: null,
      nowMs: NOW,
      settings: DEFAULT_SETTINGS,
    });
    expect(decision.status).toBe("hold");
    if (decision.status === "hold" && decision.reason === "over-pace") {
      expect(decision.blockingWindow.id).toBe("seven_day");
      expect(decision.blockingWindow.allowedPercent).toBeCloseTo(57.5);
    }
  });

  it("narrows the lead toward the reset and spends what is left in the drain lead", () => {
    const weekly = (usedPercent: number, resetsInMs: number) =>
      makeProvider({
        usageLimits: {
          checkedAt: iso(NOW - 60_000),
          windows: [
            makeWindow({
              id: "seven_day",
              kind: "weekly",
              usedPercent,
              resetsAt: iso(NOW + resetsInMs),
            }),
          ],
        },
      });
    const decide = (provider: ServerProvider, priority: number | null) =>
      evaluateUsagePaceGate({
        providers: [provider],
        instanceId: "claude-main",
        priority,
        nowMs: NOW,
        settings: { ...DEFAULT_SETTINGS, usagePaceDrainMinutes: 120 },
      });

    // A day out, pace is 144 h into the 166 h it has to reach 100%; normal may spend 15% of the rest.
    const dayOut = decide(weekly(89, DAY), null);
    expect(dayOut.status).toBe("hold");
    if (dayOut.status === "hold" && dayOut.reason === "over-pace") {
      expect(dayOut.blockingWindow.expectedPercent).toBeCloseTo((144 / 166) * 100);
      expect(dayOut.blockingWindow.allowedPercent).toBeCloseTo(88.73, 1);
    }

    // Two hours out, everything left may be spent, even at low priority.
    expect(decide(weekly(95, 2 * HOUR), -1)).toMatchObject({ status: "allow" });
    expect(decide(weekly(100, 2 * HOUR), -1)).toMatchObject({ status: "hold" });
  });

  it("paces from the user's restart to the drain lead", () => {
    const restarted = (usedPercent: number, nowMs: number) =>
      evaluateUsagePaceGate({
        providers: [
          makeProvider({
            usageLimits: {
              checkedAt: iso(nowMs),
              windows: [
                makeWindow({
                  id: "seven_day",
                  kind: "weekly",
                  usedPercent,
                  resetsAt: iso(NOW + 52 * HOUR),
                  paceStart: { at: iso(NOW), usedPercent: 80 },
                }),
              ],
            },
          }),
        ],
        instanceId: "claude-main",
        priority: -1,
        nowMs,
        settings: { ...DEFAULT_SETTINGS, usagePaceDrainMinutes: 120 },
      });
    expect(restarted(80, NOW)).toMatchObject({ status: "allow" });
    expect(restarted(81, NOW)).toMatchObject({ status: "hold" });
    // Halfway through the 50 h left, half of the remaining 20% is on pace.
    expect(restarted(89, NOW + 25 * HOUR)).toMatchObject({ status: "allow" });
    expect(restarted(91, NOW + 25 * HOUR)).toMatchObject({ status: "hold" });
    expect(restarted(99, NOW + 50 * HOUR)).toMatchObject({ status: "allow" });
  });

  it("does not renew a priority's lead when pace starts again", () => {
    const decide = (usedPercent: number, paceStart?: { at: string; usedPercent: number }) =>
      evaluateUsagePaceGate({
        providers: [
          makeProvider({
            usageLimits: {
              checkedAt: iso(NOW),
              windows: [
                makeWindow({
                  id: "seven_day",
                  kind: "weekly",
                  usedPercent,
                  resetsAt: iso(NOW + 5 * DAY),
                  ...(paceStart === undefined ? {} : { paceStart }),
                }),
              ],
            },
          }),
        ],
        instanceId: "claude-main",
        priority: 0,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      });
    // Even pace is 28.6% here and the normal lead reaches 39.3%.
    expect(decide(39)).toMatchObject({ status: "allow" });
    expect(decide(39, { at: iso(NOW), usedPercent: 35 })).toMatchObject({ status: "allow" });
    expect(decide(50, { at: iso(NOW), usedPercent: 50 })).toMatchObject({ status: "allow" });
    expect(decide(51, { at: iso(NOW), usedPercent: 50 })).toMatchObject({ status: "hold" });
  });

  it("paces Antigravity Gemini and Claude/GPT models against their own pools", () => {
    const provider = {
      ...makeProvider({
        instanceId: "antigravity",
        driver: "antigravity",
        usageLimits: {
          checkedAt: iso(NOW - 60_000),
          windows: [
            makeWindow({ id: "gemini-5h", kind: "session", usedPercent: 21 }),
            makeWindow({ id: "gemini-weekly", kind: "weekly", usedPercent: 50 }),
            makeWindow({ id: "3p-weekly", kind: "weekly", usedPercent: 100 }),
          ],
        },
      }),
      models: [],
    } as ServerProvider;
    const decide = (model: string) =>
      evaluateUsagePaceGate({
        providers: [provider],
        instanceId: "antigravity",
        model,
        priority: null,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      });
    expect(decide("gemini-4-neon")).toMatchObject({ status: "allow", reason: "under-pace" });
    expect(decide("claude-opus-5-5")).toMatchObject({
      status: "hold",
      reason: "over-pace",
      blockingWindow: { id: "3p-weekly" },
    });
  });

  it("prefers monthly over weekly as the longest cycle window while still checking session", () => {
    const provider = makeProvider({
      driver: "opencode",
      instanceId: "opencode-main",
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [
          makeWindow({ id: "session", kind: "session", usedPercent: 20 }),
          makeWindow({ id: "weekly", kind: "weekly", usedPercent: 80 }),
          makeWindow({ id: "monthly", kind: "monthly", usedPercent: 30 }),
        ],
      },
    });
    const decision = evaluateUsagePaceGate({
      providers: [provider],
      instanceId: "opencode-main",
      priority: -1,
      nowMs: NOW,
      settings: DEFAULT_SETTINGS,
    });
    expect(decision.status).toBe("allow");
  });

  it("treats an idle 0% unstarted session window as under pace", () => {
    const provider = makeProvider({
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 0,
            windowDurationMins: 300,
          },
          makeWindow({ id: "seven_day", kind: "weekly", usedPercent: 40 }),
        ],
      },
    });
    expect(
      evaluateUsagePaceGate({
        providers: [provider],
        instanceId: "claude-main",
        priority: -1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }).status,
    ).toBe("allow");
  });

  it("holds conservatively on probe failure, missing quota-capable limits, or stale snapshots", () => {
    const probeFailed = makeProvider({
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [],
        unavailable: { reason: "probeFailed" },
      },
    });
    expect(
      evaluateUsagePaceGate({
        providers: [probeFailed],
        instanceId: "claude-main",
        priority: -1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    ).toEqual({ status: "hold", reason: "usage-unavailable", capPercent: 0 });

    const pendingBoot = makeProvider({ usageLimits: undefined });
    expect(
      evaluateUsagePaceGate({
        providers: [pendingBoot],
        instanceId: "claude-main",
        priority: -1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    ).toEqual({ status: "hold", reason: "usage-unavailable", capPercent: 0 });

    const stale = makeProvider({
      usageLimits: {
        checkedAt: iso(NOW - USAGE_PACE_MAX_AGE_MS - 1_000),
        windows: [makeWindow({ id: "seven_day", kind: "weekly", usedPercent: 10 })],
      },
    });
    expect(
      evaluateUsagePaceGate({
        providers: [stale],
        instanceId: "claude-main",
        priority: -1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    ).toEqual({ status: "hold", reason: "usage-stale", capPercent: 0 });

    const pastReset = makeProvider({
      usageLimits: {
        checkedAt: iso(NOW - 2 * 60_000),
        windows: [
          makeWindow({
            id: "seven_day",
            kind: "weekly",
            usedPercent: 10,
            resetsAt: iso(NOW - 60_000),
          }),
        ],
      },
    });
    expect(
      evaluateUsagePaceGate({
        providers: [pastReset],
        instanceId: "claude-main",
        priority: -1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    ).toEqual({ status: "hold", reason: "usage-stale", capPercent: 0 });
  });

  it("allows unsupported accounts and non-quota drivers", () => {
    const unsupported = makeProvider({
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [],
        unavailable: { reason: "unsupported" },
      },
    });
    expect(
      evaluateUsagePaceGate({
        providers: [unsupported],
        instanceId: "claude-main",
        priority: -1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    ).toEqual({ status: "allow", reason: "no-quota" });

    const nonQuota = makeProvider({
      instanceId: "antigravity-main",
      driver: "antigravity",
      usageLimits: undefined,
    });
    expect(
      evaluateUsagePaceGate({
        providers: [nonQuota],
        instanceId: "antigravity-main",
        priority: -1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    ).toEqual({ status: "allow", reason: "no-quota" });
  });

  it("shares the freshest reading across instances signed into the same account", () => {
    const staleInstance = makeProvider({
      instanceId: "claude-a",
      email: "user@example.com",
      usageLimits: {
        checkedAt: iso(NOW - 2 * HOUR),
        windows: [makeWindow({ id: "seven_day", kind: "weekly", usedPercent: 10 })],
      },
    });
    const freshInstance = makeProvider({
      instanceId: "claude-b",
      email: "User@Example.com",
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [makeWindow({ id: "seven_day", kind: "weekly", usedPercent: 60 })],
      },
    });
    const resolved = resolvePaceAccount([staleInstance, freshInstance], "claude-a");
    expect(resolved?.accountKey).toBe("claudeAgent:user@example.com");
    expect(resolved?.instanceIds).toEqual(["claude-a", "claude-b"]);
    const decision = evaluateUsagePaceGate({
      providers: [staleInstance, freshInstance],
      instanceId: "claude-a",
      priority: -1,
      nowMs: NOW,
      settings: DEFAULT_SETTINGS,
    });
    expect(decision.status).toBe("hold");
    if (decision.status === "hold") {
      expect(decision.reason).toBe("over-pace");
    }
  });

  it("treats needsUsageAccess and empty usage windows without probe failure as no-quota", () => {
    const needsAccess = makeProvider({
      driver: "grok",
      instanceId: "grok-main",
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [],
        needsUsageAccess: true,
      },
    });
    expect(
      evaluateUsagePaceGate({
        providers: [needsAccess],
        instanceId: "grok-main",
        priority: -1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    ).toEqual({ status: "allow", reason: "no-quota" });

    const emptyWindows = makeProvider({
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [],
      },
    });
    expect(
      evaluateUsagePaceGate({
        providers: [emptyWindows],
        instanceId: "claude-main",
        priority: -1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    ).toEqual({ status: "allow", reason: "no-quota" });
  });

  it("separates accounts with the same email when workspaceId differs", () => {
    const personal = {
      ...makeProvider({
        instanceId: "claude-personal",
        email: "user@example.com",
        usageLimits: {
          checkedAt: iso(NOW - 60_000),
          windows: [makeWindow({ id: "seven_day", kind: "weekly", usedPercent: 10 })],
        },
      }),
      auth: { status: "authenticated", email: "user@example.com", workspaceId: "org-personal" },
    } as unknown as ServerProvider;
    const team = {
      ...makeProvider({
        instanceId: "claude-team",
        email: "user@example.com",
        usageLimits: {
          checkedAt: iso(NOW - 30_000),
          windows: [makeWindow({ id: "seven_day", kind: "weekly", usedPercent: 90 })],
        },
      }),
      auth: { status: "authenticated", email: "user@example.com", workspaceId: "org-team" },
    } as unknown as ServerProvider;

    const personalAccount = resolvePaceAccount([personal, team], "claude-personal");
    const teamAccount = resolvePaceAccount([personal, team], "claude-team");
    expect(personalAccount?.accountKey).toBe("claudeAgent:user@example.com:org-personal");
    expect(personalAccount?.instanceIds).toEqual(["claude-personal"]);
    expect(teamAccount?.accountKey).toBe("claudeAgent:user@example.com:org-team");
    expect(teamAccount?.instanceIds).toEqual(["claude-team"]);
    expect(
      evaluateUsagePaceGate({
        providers: [personal, team],
        instanceId: "claude-personal",
        priority: -1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }).status,
    ).toBe("allow");
  });

  it("respects restartedAt when computing even pace after a reset credit", () => {
    // 7-day window resets in 3.5 days, restarted 1 day ago -> elapsed since restart is 1 / 4.5 ≈ 22.2%.
    const provider = makeProvider({
      usageLimits: {
        checkedAt: iso(NOW - 60_000),
        windows: [
          makeWindow({
            id: "seven_day",
            kind: "weekly",
            usedPercent: 30,
            resetsAt: iso(NOW + 3.5 * DAY),
            restartedAt: iso(NOW - 1 * DAY),
          }),
        ],
      },
    });
    const decision = evaluateUsagePaceGate({
      providers: [provider],
      instanceId: "claude-main",
      priority: -1,
      nowMs: NOW,
      settings: DEFAULT_SETTINGS,
    });
    expect(decision.status).toBe("hold");
    if (decision.status === "hold" && decision.reason === "over-pace") {
      expect(decision.blockingWindow.expectedPercent).toBeCloseTo((1 / 4.5) * 100);
    }
  });

  it("holds unauthenticated and unavailable providers even for high priority or pace gate disabled", () => {
    const signedOut = {
      ...makeProvider({
        usageLimits: {
          checkedAt: iso(NOW - 60_000),
          windows: [makeWindow({ id: "seven_day", kind: "weekly", usedPercent: 10 })],
        },
      }),
      status: "error",
      auth: { status: "unauthenticated" },
    } as unknown as ServerProvider;
    expect(
      evaluateUsagePaceGate({
        providers: [signedOut],
        instanceId: "claude-main",
        priority: 1,
        nowMs: NOW,
        settings: { ...DEFAULT_SETTINGS, usagePaceGateEnabled: false },
      }),
    ).toEqual({ status: "hold", reason: "provider-unauthenticated" });

    const errored = {
      ...makeProvider({}),
      status: "error",
    } as unknown as ServerProvider;
    expect(
      evaluateUsagePaceGate({
        providers: [errored],
        instanceId: "claude-main",
        priority: 1,
        nowMs: NOW,
        settings: DEFAULT_SETTINGS,
      }),
    ).toEqual({ status: "hold", reason: "provider-unavailable" });
  });
});
