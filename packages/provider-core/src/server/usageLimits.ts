import type {
  ProviderUsageLimitsUpdate,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { duePaceStart, planUsageWindows } from "@t3tools/shared/usageLimits";
import { paceDrainMs, paceRestartMs, type UsagePaceSettings } from "@t3tools/shared/usagePaceGate";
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

// A token tick advances the display timestamp for the whole snapshot. Keep
// the actual probe and window times server-side, including across metadata refreshes.
const probes = new WeakMap<
  ServerProviderUsageLimits["windows"],
  ServerProviderUsageLimits | null
>();
const updateTimes = new WeakMap<ServerProviderUsageWindow, string>();
// A usage or health check can omit the workspace id. Its windows are fresh, but
// the retained id still dates from the last probe that supplied it.
const retainedWorkspaceTime = new WeakMap<ServerProviderUsageLimits["windows"], string>();
// Keep the credential digest with the auth that produced the reading, off the wire.
export const usageCredentialKeys = new WeakMap<ServerProvider["auth"], string>();
// A fallback credential can report its own limits after a workspace confirmed no budgets.
export const workspaceUsage = new WeakMap<ServerProviderUsageLimits, ServerProviderUsageLimits>();

export type UsageReport = ServerProvider & { readonly partial?: boolean };

// A probe can confirm a streamed refill without changing any displayed field.
export function usageProbeTime(provider: ServerProvider, field: "usage" | "workspace" = "usage") {
  const limits = provider.usageLimits;
  if (!limits) return;
  const original = probes.get(limits.windows);
  const probe = original === undefined ? limits : original;
  if (!probe) return;
  return field === "workspace"
    ? (retainedWorkspaceTime.get(probe.windows) ?? probe.checkedAt)
    : probe.checkedAt;
}

export function usageReports(provider: ServerProvider): UsageReport[] {
  const limits = provider.usageLimits;
  if (!limits) return [provider];
  const probe = probes.get(limits.windows);
  if (probe === undefined) return [provider];
  const reports: UsageReport[] = probe ? [{ ...provider, usageLimits: probe }] : [];
  for (const [checkedAt, windows] of Map.groupBy(
    planUsageWindows(provider.driver, limits.windows),
    (w) => updateTimes.get(w),
  )) {
    if (checkedAt && (!probe || checkedAt > probe.checkedAt))
      reports.push({ ...provider, partial: true, usageLimits: { checkedAt, windows } });
  }
  return reports;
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
      updateTimes.set(next, input.checkedAt);
      merged.set(window.id, next);
      changed = true;
    }
  }
  if (!changed && previous !== undefined) {
    return previous;
  }
  const unavailable =
    previous === undefined ? { reason: "probeFailed" as const } : previous.unavailable;
  const limits = makeUsageLimits({ checkedAt: input.checkedAt, windows: merged.values() });
  const probe = previous && probes.get(previous.windows);
  probes.set(limits.windows, probe === undefined ? (previous ?? null) : probe);
  return {
    ...limits,
    ...(previous?.resetCredits !== undefined ? { resetCredits: previous.resetCredits } : {}),
    ...(previous?.zeroSpendCap ? { zeroSpendCap: true } : {}),
    ...(unavailable !== undefined ? { unavailable } : {}),
  };
}

// Rewritten windows keep the probe and tick times recorded for the originals.
function retrackWindow(
  original: ServerProviderUsageWindow,
  rewritten: ServerProviderUsageWindow,
): ServerProviderUsageWindow {
  const updatedAt = updateTimes.get(original);
  if (updatedAt !== undefined) updateTimes.set(rewritten, updatedAt);
  return rewritten;
}

function retrackLimits(
  original: ServerProviderUsageLimits,
  windows: ServerProviderUsageLimits["windows"],
): ServerProviderUsageLimits {
  const probe = probes.get(original.windows);
  if (probe !== undefined) probes.set(windows, probe);
  const workspaceTime = retainedWorkspaceTime.get(original.windows);
  if (workspaceTime !== undefined) retainedWorkspaceTime.set(windows, workspaceTime);
  return { ...original, windows };
}

/** Providers jitter `resetsAt` by a second between reads; a real rollover moves it by hours. */
const SAME_RESET_TOLERANCE_MS = 10 * 60_000;
const RESTART_MAX_PERCENT = 5;
const RESTART_MIN_DROP = 10;

function sameReset(a: ServerProviderUsageWindow, b: ServerProviderUsageWindow): boolean {
  if (a.resetsAt === undefined || b.resetsAt === undefined) return false;
  return Math.abs(Date.parse(a.resetsAt) - Date.parse(b.resetsAt)) <= SAME_RESET_TOLERANCE_MS;
}

/** Below this, a same-reset drop is two sources rounding differently, not usage coming back. */
const ROUNDING_DIP_MAX = 2;

/**
 * Marks windows a reset credit restarted early: usage fell to near zero while the reset time
 * stayed put. The mark carries until the window rolls over. So does where pace last started again,
 * unless usage falls below it (a reset credit, or another account signed in). Returns `next`
 * when nothing changed.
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
    const carriedStart = window.paceStart ?? prior.paceStart;
    const paceStart =
      carriedStart !== undefined && carriedStart.usedPercent - window.usedPercent < ROUNDING_DIP_MAX
        ? carriedStart
        : undefined;
    if (restartedAt === window.restartedAt && paceStart === window.paceStart) return window;
    changed = true;
    return retrackWindow(window, { ...window, restartedAt, paceStart });
  });
  return changed ? retrackLimits(next, windows) : next;
}

/** Starts even pace again on windows where that is due, and drops earlier starts with gating off. */
export function restartUsagePace(
  limits: ServerProviderUsageLimits,
  settings: UsagePaceSettings | null,
): ServerProviderUsageLimits {
  let changed = false;
  const windows = limits.windows.map((window) => {
    const everyMs = paceRestartMs(window.kind, settings);
    const paceStart =
      everyMs === null
        ? undefined
        : (duePaceStart(window, limits.checkedAt, everyMs, paceDrainMs(window.kind, settings)) ??
          window.paceStart);
    if (paceStart === window.paceStart) return window;
    changed = true;
    return retrackWindow(window, { ...window, paceStart });
  });
  return changed ? retrackLimits(limits, windows) : limits;
}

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
    return retrackWindow(window, { ...window, usedPercent: prior.usedPercent });
  });
  return changed ? retrackLimits(next, windows) : next;
}

function usageWindowEquals(a: ServerProviderUsageWindow, b: ServerProviderUsageWindow): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.label === b.label &&
    a.usedPercent === b.usedPercent &&
    a.overageAllowed === b.overageAllowed &&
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
  readonly retainedWorkspace?: ServerProvider | undefined;
}): ServerProviderUsageLimits | undefined {
  const { published, probed, retainedWorkspace } = input;
  if (probed && retainedWorkspace?.auth.workspaceId) {
    retainedWorkspaceTime.set(
      probed.windows,
      usageProbeTime(retainedWorkspace, "workspace") ?? retainedWorkspace.checkedAt,
    );
  }
  if (!published) return probed;
  const previous = probes.get(published.windows);
  // Bare unsupported means the account has no limits. With a message it asks for a sign-in or
  // update that may since have happened, so a failed read replaces it.
  if (
    published.unavailable?.reason === "unsupported" &&
    !published.unavailable.message &&
    probed?.unavailable?.reason === "probeFailed"
  )
    return published;
  if (
    published.unavailable &&
    (published.unavailable.reason !== "probeFailed" || previous === undefined)
  )
    return probed;
  if (probed?.unavailable?.reason === "probeFailed") return published;
  if (
    probed &&
    !probed.unavailable &&
    !probed.needsUsageAccess &&
    Date.parse(published.checkedAt) > Date.parse(probed.checkedAt)
  ) {
    // A tick during a probe only supersedes the windows it updated.
    if (
      previous !== undefined &&
      (!previous || previous.unavailable || previous.checkedAt < probed.checkedAt)
    ) {
      const merged = new Map(probed.windows.map((window) => [window.id, window]));
      for (const window of published.windows) {
        if ((updateTimes.get(window) ?? "") > probed.checkedAt) merged.set(window.id, window);
      }
      const windows = sortWindows(merged.values());
      probes.set(windows, probed);
      return { ...probed, checkedAt: published.checkedAt, windows };
    }
    // A cached read that predates a turn-driven update keeps the update's newer windows,
    // and still contributes windows only it reports.
    const merged = new Map(probed.windows.map((window) => [window.id, window]));
    for (const window of published.windows) merged.set(window.id, window);
    const windows = sortWindows(merged.values());
    if (previous !== undefined) probes.set(windows, previous);
    return { ...probed, checkedAt: published.checkedAt, windows };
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
