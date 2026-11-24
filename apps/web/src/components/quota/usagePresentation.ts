import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageHistorySample,
} from "@t3tools/contracts";
import { windowScopeName } from "@t3tools/client-runtime/state/quota";
import { msg } from "gt-react";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";

import { m, type MessageResolver } from "../../i18n/messages";
import type { UsageAccountView } from "../../state/quota";

export { windowScopeName };

/**
 * Pure helpers for the usage meters, so the ordering and emphasis rules are unit-testable. A
 * model-scoped window is labelled `<Kind> · <Model>` (Claude's `Weekly · Fable`); an account-wide
 * window carries the kind's generic label.
 */

export interface SeriesStyle {
  readonly color: string;
  readonly dashArray: string | undefined;
}

/**
 * Chart series in the provider's color, matching the meters. Series past the first step away from
 * it in colour and dash together; the label at each line end carries identity, never colour alone.
 */
export function seriesStyle(index: number, color: string): SeriesStyle {
  if (index === 0) return { color, dashArray: undefined };
  if (index === 1) {
    return { color: `color-mix(in oklab, ${color} 50%, var(--foreground))`, dashArray: "6 3" };
  }
  return { color: "var(--muted-foreground)", dashArray: "2 3" };
}

/** Nominal window length in hours, from the provider when it says, else by kind. */
export function windowHours(window: ServerProviderUsageWindow): number {
  if (window.windowDurationMins !== undefined && window.windowDurationMins > 0) {
    return window.windowDurationMins / 60;
  }
  switch (window.kind) {
    case "session":
      return 5;
    case "weekly":
      return 7 * 24;
    case "monthly":
      return 30 * 24;
    case "other":
      return 24;
  }
}

/** A redeemed reset credit zeroes usage but keeps the reset time; providers jitter it by a second. */
const SAME_RESET_TOLERANCE_MS = 10 * 60_000;
const RESTART_MAX_PERCENT = 5;
const RESTART_MIN_DROP = 10;

/**
 * Times inside the window `[resetMs - spanMs, resetMs)` where usage fell to near zero without
 * the reset time moving: a reset credit restarted the allowance early.
 */
export function earlyRestartTimes(
  samples: ReadonlyArray<UsageHistorySample>,
  resetMs: number,
  spanMs: number,
): number[] {
  const inWindow = (sample: UsageHistorySample) =>
    sample.resetsAt !== null &&
    Math.abs(Date.parse(sample.resetsAt) - resetMs) <= SAME_RESET_TOLERANCE_MS;
  const restarts: number[] = [];
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1]!;
    const sample = samples[index]!;
    const atMs = Date.parse(sample.capturedAt);
    if (
      inWindow(previous) &&
      inWindow(sample) &&
      atMs > resetMs - spanMs &&
      atMs < resetMs &&
      sample.percent <= RESTART_MAX_PERCENT &&
      previous.percent - sample.percent >= RESTART_MIN_DROP
    ) {
      restarts.push(atMs);
    }
  }
  return restarts;
}

/**
 * Even-pace reference as `[timeMs, percent]` vertices: 0% at `startMs` rising to 100% at
 * `endMs`, dropping back to 0% at each restart and rising again from there — a sawtooth.
 */
export function evenPacePoints(
  startMs: number,
  endMs: number,
  restarts: ReadonlyArray<number>,
): Array<readonly [number, number]> {
  const points: Array<readonly [number, number]> = [[startMs, 0]];
  let segmentStart = startMs;
  for (const restart of restarts) {
    if (restart <= segmentStart || restart >= endMs) continue;
    points.push([restart, ((restart - segmentStart) / (endMs - segmentStart)) * 100], [restart, 0]);
    segmentStart = restart;
  }
  points.push([endMs, 100]);
  return points;
}

export interface LimitGroup {
  readonly key: string;
  /** Null for a lone `other` window, whose own label says what it is. */
  readonly title: string | null;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  /** A window whose reset every window in the group shares, or null when they differ. */
  readonly sharedReset: ServerProviderUsageWindow | null;
}

/** The meter group a window sits in: one per kind, except each `other` window, which has no common length. */
function limitGroupKey(window: ServerProviderUsageWindow): string {
  return window.kind === "other" ? `other:${window.id}` : window.kind;
}

/** Windows grouped by length, in display order, each group titled by its length. */
export function limitGroups(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  resolve: MessageResolver = m,
): LimitGroup[] {
  const byKey = new Map<string, ServerProviderUsageWindow[]>();
  for (const window of sortWindowsForDisplay(windows)) {
    const key = limitGroupKey(window);
    byKey.set(key, [...(byKey.get(key) ?? []), window]);
  }
  return [...byKey].map(([key, grouped]) => ({
    key,
    title: limitGroupTitle(grouped[0]!, resolve),
    windows: grouped,
    sharedReset: sharedResetWindow(grouped),
  }));
}

function limitGroupTitle(window: ServerProviderUsageWindow, resolve: MessageResolver) {
  switch (window.kind) {
    case "session":
      return windowHours(window) === 5
        ? resolve(msg("5-hour", { $context: "heading over the 5-hour usage limits" }))
        : resolve(msg("Session", { $context: "heading over the session usage limits" }));
    case "weekly":
      return resolve(msg("Weekly", { $context: "heading over the weekly usage limits" }));
    case "monthly":
      return resolve(msg("Monthly", { $context: "heading over the monthly usage limits" }));
    case "other":
      return null;
  }
}

function sharedResetWindow(windows: ReadonlyArray<ServerProviderUsageWindow>) {
  const resets = windows.map((window) => (window.resetsAt ? Date.parse(window.resetsAt) : NaN));
  const first = resets[0]!;
  if (Number.isNaN(first)) return null;
  return resets.every((reset) => Math.abs(reset - first) <= SAME_RESET_TOLERANCE_MS)
    ? windows[0]!
    : null;
}

/** A meter row under its group's heading names only its model; a headerless row keeps its label. */
export function limitRowLabel(
  window: ServerProviderUsageWindow,
  resolve: MessageResolver = m,
): string {
  if (window.kind === "other") return window.label;
  return windowScopeName(window) ?? resolve(msg("All models"));
}

export function windowShortLabel(
  window: ServerProviderUsageWindow,
  resolve: MessageResolver = m,
): string {
  const scope = windowScopeName(window);
  switch (window.kind) {
    case "session":
      return windowHours(window) === 5
        ? resolve(msg("5h", { $context: "5-hour usage window, abbreviated" }))
        : window.label;
    case "weekly":
      return scope === null
        ? resolve(msg("Week", { $context: "weekly usage window" }))
        : resolve(msg("Week · {scope}", { scope }));
    case "monthly":
      return scope === null
        ? resolve(msg("Month", { $context: "monthly usage window" }))
        : resolve(msg("Month · {scope}", { scope }));
    case "other":
      return window.label;
  }
}

/** In a chart of one kind the kind is the chart's, so each series names only its scope. */
export function windowSeriesLabel(
  window: ServerProviderUsageWindow,
  charted: ReadonlyArray<ServerProviderUsageWindow>,
  resolve: MessageResolver = m,
): string {
  if (charted.length < 2 || charted.some((other) => other.kind !== window.kind)) {
    return windowShortLabel(window, resolve);
  }
  return windowScopeName(window) ?? resolve(msg("All models"));
}

export function windowLongLabel(
  window: ServerProviderUsageWindow,
  resolve: MessageResolver = m,
): string {
  const scope = windowScopeName(window);
  const scopeLabel = scope === null ? resolve(msg("all models")) : scope;
  switch (window.kind) {
    case "session":
      return windowHours(window) === 5
        ? resolve(msg("5-hour window · {scope}", { scope: scopeLabel }))
        : resolve(msg("{label} window · {scope}", { label: window.label, scope: scopeLabel }));
    case "weekly":
      return resolve(msg("Weekly window · {scope}", { scope: scopeLabel }));
    case "monthly":
      return resolve(msg("Monthly window · {scope}", { scope: scopeLabel }));
    case "other":
      return `${window.label} · ${scopeLabel}`;
  }
}

const WINDOW_KIND_ORDER: Readonly<Record<ServerProviderUsageWindow["kind"], number>> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

/** Session first, then weekly (account-wide before scoped), then the rest. */
export function sortWindowsForDisplay(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
): Array<ServerProviderUsageWindow> {
  return [...windows].sort((a, b) => {
    const kindDelta = WINDOW_KIND_ORDER[a.kind] - WINDOW_KIND_ORDER[b.kind];
    if (kindDelta !== 0) return kindDelta;
    const aScope = windowScopeName(a);
    const bScope = windowScopeName(b);
    if ((aScope === null) !== (bScope === null)) return aScope === null ? -1 : 1;
    return (aScope ?? "").localeCompare(bScope ?? "");
  });
}

/**
 * What to show instead of bars. Upstream phrases the unavailable reasons;
 * limits with windows have nothing to say here.
 */
export function unavailableLabel(limits: ServerProviderUsageLimits): string | null {
  return limitsNotice(limits);
}

/**
 * Slack past the server's own refresh interval before the strip asks for a
 * read itself. The server's ticks keep `checkedAt` inside the interval while
 * it sees a focused window, so the strip only fills the gaps it leaves.
 */
const REFRESH_GRACE_MS = 60_000;
/** Numbers younger than this never read as stale, however short the interval. */
const MIN_STALE_AFTER_MS = 10 * 60_000;

/**
 * The oldest read among accounts that can report limits; that is the one a
 * refresh would bring forward. Unsupported accounts never get newer.
 */
export function oldestUsageCheckMs(
  accounts: ReadonlyArray<Pick<UsageAccountView, "limits">>,
): number | null {
  let oldest: number | null = null;
  for (const account of accounts) {
    if (account.limits.unavailable?.reason === "unsupported") continue;
    const checkedMs = Date.parse(account.limits.checkedAt);
    if (Number.isFinite(checkedMs) && (oldest === null || checkedMs < oldest)) oldest = checkedMs;
  }
  return oldest;
}

/**
 * Whether an on-screen strip should ask the server for fresh limits. A
 * non-positive interval means the user turned background refresh off, which
 * the strip honours too.
 */
export function usageRefreshDue(
  checkedMs: number | null,
  nowMs: number,
  refreshIntervalMs: number,
): boolean {
  if (checkedMs === null || refreshIntervalMs <= 0) return false;
  return nowMs - checkedMs > refreshIntervalMs + REFRESH_GRACE_MS;
}

/** Old enough that the meters should say so instead of passing for current. */
export function usageIsStale(
  checkedMs: number | null,
  nowMs: number,
  refreshIntervalMs: number,
): boolean {
  if (checkedMs === null) return false;
  return nowMs - checkedMs > Math.max(MIN_STALE_AFTER_MS, 2 * refreshIntervalMs);
}

export function formatUsageAge(checkedMs: number, nowMs: number): string {
  const ageMs = nowMs - checkedMs;
  return ageMs < 60_000 ? "just now" : `${formatDuration(ageMs)} ago`;
}

export function formatPercent(percent: number): string {
  if (!Number.isFinite(percent)) return "–";
  if (percent > 0 && percent < 10) {
    return `${percent.toFixed(1).replace(/\.0$/, "")}%`;
  }
  return `${Math.round(percent)}%`;
}

/**
 * The provider window id a queued-message trigger should watch for a kind:
 * the account-wide window of that kind when the account has one, else the
 * fork's legacy `<kind>:all` id, which the server still resolves by kind.
 */
export function accountWindowIdForKind(
  account: Pick<UsageAccountView, "limits">,
  kind: ServerProviderUsageWindow["kind"],
): string {
  const window = sortWindowsForDisplay(account.limits.windows).find(
    (candidate) => candidate.kind === kind && windowScopeName(candidate) === null,
  );
  return window?.id ?? `${kind}:all`;
}

/**
 * Which window resets a send-later trigger can usefully wait on. A 5-hour reset
 * frees nothing while the weekly allowance is spent. With no windows reported
 * the account's shape is unknown, so both stay on offer.
 */
export function sendLaterWindowKinds(account: Pick<UsageAccountView, "limits">): {
  readonly session: boolean;
  readonly weekly: boolean;
} {
  const windows = account.limits.windows.filter((window) => windowScopeName(window) === null);
  if (windows.length === 0) return { session: true, weekly: true };
  const weeklyWindows = windows.filter((window) => window.kind === "weekly");
  const weeklySpent = weeklyWindows.some((window) => window.usedPercent >= 100);
  return {
    session: !weeklySpent && windows.some((window) => window.kind === "session"),
    weekly: weeklyWindows.length > 0,
  };
}

/** Whether a trigger's window id names the weekly window. */
export function isWeeklyTriggerWindow(windowId: string): boolean {
  return windowId.startsWith("seven_day") || windowId.startsWith("weekly");
}
