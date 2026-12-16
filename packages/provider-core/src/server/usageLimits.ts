import type {
  ProviderUsageLimitsUpdate,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

const WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

export function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

function sortWindows(
  windows: Iterable<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  return [...windows].toSorted(
    (left, right) =>
      WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind] ||
      left.id.localeCompare(right.id),
  );
}

export function makeUsageLimits(input: {
  readonly checkedAt: string;
  readonly windows: Iterable<ServerProviderUsageWindow>;
}): ServerProviderUsageLimits {
  return { checkedAt: input.checkedAt, windows: sortWindows(input.windows) };
}

export function makeUnavailableUsageLimits(input: {
  readonly checkedAt: string;
  readonly reason: "unsupported" | "probeFailed";
  readonly message?: string;
}): ServerProviderUsageLimits {
  return {
    checkedAt: input.checkedAt,
    windows: [],
    unavailable: {
      reason: input.reason,
      ...(input.message ? { message: input.message } : {}),
    },
  };
}

export function applyUsageLimitsUpdate(input: {
  readonly previous: ServerProviderUsageLimits | undefined;
  readonly update: ProviderUsageLimitsUpdate;
  readonly checkedAt: string;
}): ServerProviderUsageLimits | undefined {
  const { previous, update } = input;
  if (update.windows.length === 0 || previous?.unavailable?.reason === "unsupported") {
    return previous;
  }
  const merged = new Map(previous?.windows.map((window) => [window.id, window] as const));
  // Codex repeats unchanged limits on token ticks; avoid allocating snapshots for no-ops.
  let changed = false;
  for (const window of update.windows) {
    const existing = merged.get(window.id);
    const next: ServerProviderUsageWindow = {
      ...window,
      usedPercent: clampPercent(window.usedPercent),
      ...(window.resetsAt === undefined && existing?.resetsAt !== undefined
        ? { resetsAt: existing.resetsAt }
        : {}),
      ...(window.windowDurationMins === undefined && existing?.windowDurationMins !== undefined
        ? { windowDurationMins: existing.windowDurationMins }
        : {}),
    };
    if (existing === undefined || !usageWindowEquals(existing, next)) {
      merged.set(window.id, next);
      changed = true;
    }
  }
  if (!changed && previous !== undefined) {
    return previous;
  }
  const unavailable =
    previous === undefined ? { reason: "probeFailed" as const } : previous.unavailable;
  return {
    ...makeUsageLimits({ checkedAt: input.checkedAt, windows: merged.values() }),
    ...(previous?.resetCredits !== undefined ? { resetCredits: previous.resetCredits } : {}),
    ...(previous?.zeroSpendCap ? { zeroSpendCap: true } : {}),
    ...(unavailable !== undefined ? { unavailable } : {}),
  };
}

/** Providers jitter `resetsAt` by a second between reads; a real rollover moves it by hours. */
const SAME_RESET_TOLERANCE_MS = 10 * 60_000;
const RESTART_MAX_PERCENT = 5;
const RESTART_MIN_DROP = 10;

function sameReset(a: ServerProviderUsageWindow, b: ServerProviderUsageWindow): boolean {
  if (a.resetsAt === undefined || b.resetsAt === undefined) return false;
  return Math.abs(Date.parse(a.resetsAt) - Date.parse(b.resetsAt)) <= SAME_RESET_TOLERANCE_MS;
}

/**
 * Marks windows a reset credit restarted early: usage fell to near zero while the reset time
 * stayed put. The mark carries until the window rolls over. Returns `next` when nothing changed.
 */
export function carryUsageRestarts(
  previous: ServerProviderUsageLimits | undefined,
  next: ServerProviderUsageLimits,
): ServerProviderUsageLimits {
  if (previous === undefined || previous === next) return next;
  const before = new Map(previous.windows.map((window) => [window.id, window] as const));
  let changed = false;
  const windows = next.windows.map((window) => {
    const prior = before.get(window.id);
    if (prior === undefined || !sameReset(prior, window)) return window;
    const restartedAt =
      window.usedPercent <= RESTART_MAX_PERCENT &&
      prior.usedPercent - window.usedPercent >= RESTART_MIN_DROP
        ? next.checkedAt
        : (window.restartedAt ?? prior.restartedAt);
    if (restartedAt === undefined || restartedAt === window.restartedAt) return window;
    changed = true;
    return { ...window, restartedAt };
  });
  return changed ? { ...next, windows } : next;
}

/** Below this, a same-reset drop is two sources rounding differently, not usage coming back. */
const ROUNDING_DIP_MAX = 2;

/**
 * Keeps the higher reading when a window dips slightly under the same reset. Claude's stream
 * events read a point under its usage probe, and alternating them let the pace gate start work
 * on the lower one. Returns `next` when nothing changed.
 */
export function holdUsageRoundingDips(
  previous: ServerProviderUsageLimits | undefined,
  next: ServerProviderUsageLimits,
): ServerProviderUsageLimits {
  if (previous === undefined || previous === next) return next;
  const before = new Map(previous.windows.map((window) => [window.id, window] as const));
  let changed = false;
  const windows = next.windows.map((window) => {
    const prior = before.get(window.id);
    if (prior === undefined || !sameReset(prior, window)) return window;
    const dip = prior.usedPercent - window.usedPercent;
    if (dip <= 0 || dip >= ROUNDING_DIP_MAX) return window;
    changed = true;
    return { ...window, usedPercent: prior.usedPercent };
  });
  return changed ? { ...next, windows } : next;
}

function usageWindowEquals(a: ServerProviderUsageWindow, b: ServerProviderUsageWindow): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.label === b.label &&
    a.usedPercent === b.usedPercent &&
    (a.modelIds === b.modelIds ||
      (a.modelIds !== undefined &&
        b.modelIds !== undefined &&
        a.modelIds.length === b.modelIds.length &&
        a.modelIds.every((id, index) => id === b.modelIds?.[index]))) &&
    (a.providerIds === b.providerIds ||
      (a.providerIds !== undefined &&
        b.providerIds !== undefined &&
        a.providerIds.length === b.providerIds.length &&
        a.providerIds.every((id, index) => id === b.providerIds?.[index]))) &&
    a.resetsAt === b.resetsAt &&
    a.windowDurationMins === b.windowDurationMins
  );
}

export function resolveUsageLimitsAfterProbe(input: {
  readonly published: ServerProviderUsageLimits | undefined;
  readonly probed: ServerProviderUsageLimits | undefined;
}): ServerProviderUsageLimits | undefined {
  const { published, probed } = input;
  if (probed?.unavailable?.reason === "probeFailed" && published && !published.unavailable) {
    return published;
  }
  // A driver can answer from a cached read that predates a turn-driven update;
  // windows the update refreshed since then keep its newer numbers.
  if (
    probed &&
    published &&
    !probed.unavailable &&
    !published.unavailable &&
    !probed.needsUsageAccess &&
    Date.parse(published.checkedAt) > Date.parse(probed.checkedAt)
  ) {
    const windows = new Map(probed.windows.map((window) => [window.id, window] as const));
    for (const window of published.windows) windows.set(window.id, window);
    return {
      ...probed,
      ...makeUsageLimits({ checkedAt: published.checkedAt, windows: windows.values() }),
    };
  }
  return probed;
}

/** What a provider reports when its limits need the user's usage access first. */
const needsUsageAccessLimits: Effect.Effect<ServerProviderUsageLimits> = Effect.map(
  DateTime.now,
  (now) => ({ checkedAt: DateTime.formatIso(now), windows: [], needsUsageAccess: true }),
);

/** Runs a limits read that opens the provider's own sign-in files only once the user allows usage access. */
export const withUsageAccess = <E, R>(
  usageAccess: Effect.Effect<boolean>,
  read: Effect.Effect<ServerProviderUsageLimits, E, R>,
): Effect.Effect<ServerProviderUsageLimits, E, R> =>
  Effect.flatMap(usageAccess, (allowed) => (allowed ? read : needsUsageAccessLimits));
