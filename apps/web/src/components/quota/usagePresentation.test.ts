import { describe, expect, it } from "vite-plus/test";
import type { ServerProviderUsageWindow } from "@t3tools/contracts";

import {
  accountWindowIdForKind,
  earlyRestartTimes,
  evenPacePoints,
  formatPercent,
  formatUsageAge,
  limitGroups,
  limitRowLabel,
  oldestUsageCheckMs,
  sendLaterWindowKinds,
  sortWindowsForDisplay,
  usageIsStale,
  usageRefreshDue,
  windowScopeName,
  windowSeriesLabel,
  windowShortLabel,
} from "./usagePresentation";

const makeWindow = (overrides: Partial<ServerProviderUsageWindow>): ServerProviderUsageWindow => ({
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 50,
  windowDurationMins: 7 * 24 * 60,
  ...overrides,
});

const session = makeWindow({
  id: "five_hour",
  kind: "session",
  label: "Session",
  windowDurationMins: 300,
});
const weekly = makeWindow({ id: "seven_day" });
const weeklyFable = makeWindow({ id: "seven_day_fable", label: "Fable" });
const weeklyOpus = makeWindow({ id: "seven_day_opus", label: "Opus" });
const geminiWeekly = makeWindow({ id: "gemini-weekly", label: "Gemini · Weekly" });
const sharedWeekly = makeWindow({ id: "3p-weekly", label: "Claude & GPT (shared) · Weekly" });
const monthly = makeWindow({
  id: "monthly",
  kind: "monthly",
  label: "Monthly",
  windowDurationMins: 720 * 60,
});

describe("windowScopeName", () => {
  it("treats the provider's kind-labelled windows as account-wide", () => {
    expect(windowScopeName(session)).toBeNull();
    expect(windowScopeName(weekly)).toBeNull();
    expect(windowScopeName(makeWindow({ id: "primary", label: "Primary" }))).toBeNull();
  });

  it("reads a model-scoped window's model off its label", () => {
    expect(windowScopeName(weeklyFable)).toBe("Fable");
    // Claude's probe labels scoped weeklies `Weekly · <model>`.
    expect(windowScopeName(makeWindow({ id: "seven_day_fable", label: "Weekly · Fable" }))).toBe(
      "Fable",
    );
    // Antigravity puts the kind last.
    expect(windowScopeName(geminiWeekly)).toBe("Gemini");
    expect(
      windowScopeName(
        makeWindow({ id: "3p-5h", kind: "session", label: "Claude & GPT (shared) · 5-hour" }),
      ),
    ).toBe("Claude & GPT (shared)");
  });
});

describe("limitGroups", () => {
  it("groups by window length in display order, each row named by its model", () => {
    const reported = makeWindow({
      id: "gemini-quota",
      kind: "other",
      label: "Gemini · Reported quota",
    });
    const groups = limitGroups([reported, monthly, weeklyFable, session, weekly]);
    expect(
      groups.map((group) => [group.title, group.windows.map((w) => limitRowLabel(w))]),
    ).toEqual([
      ["5-hour", ["All models"]],
      ["Weekly", ["All models", "Fable"]],
      ["Monthly", ["All models"]],
      [null, ["Gemini · Reported quota"]],
    ]);
  });

  it("names a reset in the heading only when every row shares it", () => {
    const at = (resetsAt: string, window: ServerProviderUsageWindow) => ({ ...window, resetsAt });
    const [together] = limitGroups([
      at("2026-11-24T10:00:00.000Z", geminiWeekly),
      at("2026-11-24T10:05:00.000Z", sharedWeekly),
    ]);
    expect(together!.sharedReset).not.toBeNull();
    const [apart] = limitGroups([
      at("2026-11-24T10:00:00.000Z", geminiWeekly),
      at("2026-11-26T10:00:00.000Z", sharedWeekly),
    ]);
    expect(apart!.sharedReset).toBeNull();
    expect(apart!.windows.map((w) => limitRowLabel(w))).toEqual([
      "Claude & GPT (shared)",
      "Gemini",
    ]);
  });
});

describe("windowShortLabel", () => {
  it("names the windows the way the strip has always shown them", () => {
    expect(windowShortLabel(session)).toBe("5h");
    expect(windowShortLabel(weekly)).toBe("Week");
    expect(windowShortLabel(weeklyFable)).toBe("Week · Fable");
    expect(windowShortLabel(monthly)).toBe("Month");
  });

  it("drops the kind in a chart legend when every series shares it", () => {
    expect(windowSeriesLabel(weekly, [weekly, weeklyFable])).toBe("All models");
    expect(windowSeriesLabel(weeklyFable, [weekly, weeklyFable])).toBe("Fable");
    expect(windowSeriesLabel(weeklyFable, [weeklyFable, monthly])).toBe("Week · Fable");
    expect(windowSeriesLabel(weeklyFable, [weeklyFable])).toBe("Week · Fable");
  });
});

describe("sortWindowsForDisplay", () => {
  it("orders session, then weekly (account-wide before scoped, scoped alphabetical), then monthly", () => {
    const sorted = sortWindowsForDisplay([monthly, weeklyOpus, weeklyFable, weekly, session]);
    expect(sorted.map((window) => window.id)).toEqual([
      "five_hour",
      "seven_day",
      "seven_day_fable",
      "seven_day_opus",
      "monthly",
    ]);
  });

  it("does not mutate the input array", () => {
    const input = [weekly, session];
    sortWindowsForDisplay(input);
    expect(input.map((window) => window.id)).toEqual(["seven_day", "five_hour"]);
  });
});

describe("accountWindowIdForKind", () => {
  it("picks the account-wide window of the kind", () => {
    const account = {
      limits: { checkedAt: "2026-09-10T00:00:00.000Z", windows: [weeklyFable, weekly, session] },
    };
    expect(accountWindowIdForKind(account, "weekly")).toBe("seven_day");
    expect(accountWindowIdForKind(account, "session")).toBe("five_hour");
  });

  it("falls back to the legacy kind id the server still resolves", () => {
    const account = { limits: { checkedAt: "2026-09-10T00:00:00.000Z", windows: [session] } };
    expect(accountWindowIdForKind(account, "weekly")).toBe("weekly:all");
  });
});

describe("sendLaterWindowKinds", () => {
  const kindsFor = (windows: ReadonlyArray<ServerProviderUsageWindow>) =>
    sendLaterWindowKinds({ limits: { checkedAt: "2026-09-10T00:00:00.000Z", windows } });

  it("offers each reset the account has", () => {
    expect(kindsFor([session, weekly])).toEqual({ session: true, weekly: true });
    expect(kindsFor([weekly, weeklyFable])).toEqual({ session: false, weekly: true });
    expect(kindsFor([session])).toEqual({ session: true, weekly: false });
  });

  it("drops the 5-hour reset while the weekly allowance is spent", () => {
    expect(kindsFor([session, makeWindow({ usedPercent: 100 })])).toEqual({
      session: false,
      weekly: true,
    });
    // A spent model-scoped weekly still leaves other models usable.
    expect(kindsFor([session, weekly, makeWindow({ ...weeklyFable, usedPercent: 100 })])).toEqual({
      session: true,
      weekly: true,
    });
  });

  it("keeps both on offer when the account reports no windows", () => {
    expect(kindsFor([])).toEqual({ session: true, weekly: true });
  });
});

describe("usage freshness", () => {
  const nowMs = Date.parse("2026-09-10T12:00:00Z");
  const fiveMinutes = 5 * 60_000;
  const minutesAgo = (minutes: number) => nowMs - minutes * 60_000;

  it("asks for a read only once the server's own interval has clearly lapsed", () => {
    expect(usageRefreshDue(minutesAgo(5.5), nowMs, fiveMinutes)).toBe(false);
    expect(usageRefreshDue(minutesAgo(7), nowMs, fiveMinutes)).toBe(true);
  });

  it("never asks when background refresh is off or nothing has been read", () => {
    expect(usageRefreshDue(minutesAgo(120), nowMs, 0)).toBe(false);
    expect(usageRefreshDue(null, nowMs, fiveMinutes)).toBe(false);
  });

  it("marks numbers stale after twice the interval, and never inside ten minutes", () => {
    expect(usageIsStale(minutesAgo(9), nowMs, fiveMinutes)).toBe(false);
    expect(usageIsStale(minutesAgo(11), nowMs, fiveMinutes)).toBe(true);
    expect(usageIsStale(minutesAgo(25), nowMs, 15 * 60_000)).toBe(false);
    expect(usageIsStale(minutesAgo(31), nowMs, 15 * 60_000)).toBe(true);
  });

  it("dates by the oldest account that can still get newer", () => {
    const at = (iso: string, reason?: "unsupported" | "probeFailed") => ({
      limits: {
        checkedAt: iso,
        windows: [],
        ...(reason ? { unavailable: { reason } } : {}),
      },
    });
    expect(
      oldestUsageCheckMs([
        at("2026-09-10T11:50:00Z"),
        at("2026-09-10T09:00:00Z", "unsupported"),
        at("2026-09-10T11:20:00Z", "probeFailed"),
      ]),
    ).toBe(Date.parse("2026-09-10T11:20:00Z"));
    expect(oldestUsageCheckMs([at("2026-09-10T09:00:00Z", "unsupported")])).toBeNull();
  });

  it("formats the age of a read", () => {
    expect(formatUsageAge(nowMs - 20_000, nowMs)).toBe("just now");
    expect(formatUsageAge(minutesAgo(125), nowMs)).toBe("2h 5m ago");
  });
});

describe("formatPercent", () => {
  it("keeps one decimal below ten percent and rounds above", () => {
    expect(formatPercent(3.25)).toBe("3.3%");
    expect(formatPercent(3)).toBe("3%");
    expect(formatPercent(42.6)).toBe("43%");
  });
});

describe("reset-credit pace restarts", () => {
  const resetsAt = "2026-11-20T10:00:00.000Z";
  const resetMs = Date.parse(resetsAt);
  const week = 7 * 24 * 3600_000;
  const sample = (capturedAt: string, percent: number, at: string | null = resetsAt) => ({
    capturedAt,
    percent,
    resetsAt: at,
  });

  it("finds a redeemed reset but not the weekly rollover or a partial drop", () => {
    const samples = [
      sample("2026-11-13T09:50:00.000Z", 100, "2026-11-13T10:00:00.000Z"),
      sample("2026-11-13T11:52:00.000Z", 25),
      sample("2026-11-14T04:00:00.000Z", 80),
      // A different account's read: big drop, but not to zero.
      sample("2026-11-14T04:05:00.000Z", 40),
      sample("2026-11-16T02:15:00.000Z", 100, "2026-11-20T09:59:59.500Z"),
      sample("2026-11-16T02:22:00.000Z", 0),
      sample("2026-11-16T03:00:00.000Z", 3),
    ];
    expect(earlyRestartTimes(samples, resetMs, week)).toEqual([
      Date.parse("2026-11-16T02:22:00.000Z"),
    ]);
  });

  it("draws a sawtooth that drops to zero at each restart", () => {
    const start = resetMs - 100;
    expect(evenPacePoints(start, resetMs, [])).toEqual([
      [start, 0],
      [resetMs, 100],
    ]);
    expect(evenPacePoints(start, resetMs, [start + 50, start + 75])).toEqual([
      [start, 0],
      [start + 50, 50],
      [start + 50, 0],
      [start + 75, 50],
      [start + 75, 0],
      [resetMs, 100],
    ]);
  });
});
