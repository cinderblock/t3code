import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_USAGE_PACE_CAPS,
  DEFAULT_USAGE_PACE_DRAIN_MINUTES,
  DEFAULT_USAGE_PACE_RESTART_HOURS,
  type UsagePaceCaps,
} from "@t3tools/contracts/settings";

import { antigravityWindowAppliesToModel, elapsedShare, type PaceOptions } from "./usageLimits.ts";

export type UsagePacePriorityGroup = "high" | "normal" | "low";

/** Drivers that report subscription usage limits; undefined limits on them mean probe pending. */
const QUOTA_CAPABLE_DRIVERS: ReadonlySet<string> = new Set([
  "claudeAgent",
  "codex",
  "cursor",
  "grok",
  "muse",
  "opencode",
]);

/** Older snapshots are treated as stale so a failed probe cannot cause runaway starts. */
export const USAGE_PACE_MAX_AGE_MS = 30 * 60_000;

export interface UsagePaceSettings {
  readonly usagePaceGateEnabled?: boolean | undefined;
  readonly usagePaceCaps?: UsagePaceCaps | undefined;
  readonly usagePaceDrainMinutes?: number | undefined;
  readonly usagePaceRestartHours?: number | undefined;
}

export interface UsagePaceBlockingWindow {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly usedPercent: number;
  readonly expectedPercent: number;
  readonly allowedPercent: number;
}

export type UsagePaceGateDecision =
  | {
      readonly status: "allow";
      readonly reason: "unlimited" | "no-quota";
    }
  | {
      readonly status: "allow";
      readonly reason: "under-pace";
      readonly checkedAtMs: number;
      /** Points left before the tightest gated window reaches its cap. */
      readonly headroomPercent: number;
    }
  | {
      readonly status: "hold";
      readonly reason: "over-pace";
      readonly capPercent: number;
      readonly blockingWindow: UsagePaceBlockingWindow;
    }
  | {
      readonly status: "hold";
      readonly reason: "usage-unavailable" | "usage-stale";
      readonly capPercent: number;
    }
  | {
      readonly status: "hold";
      readonly reason: "provider-unauthenticated" | "provider-unavailable";
    };

export interface ResolvedPaceAccount {
  readonly accountKey: string;
  readonly driver: ProviderDriverKind;
  readonly provider: ServerProvider;
  readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly limits: ServerProviderUsageLimits | undefined;
}

export function priorityGroupForPace(priority: number | null | undefined): UsagePacePriorityGroup {
  const value = priority ?? 0;
  if (value > 0) return "high";
  if (value < 0) return "low";
  return "normal";
}

export function paceCapForPriority(
  priority: number | null | undefined,
  settings: UsagePaceSettings | null | undefined,
): number | null {
  if (settings?.usagePaceGateEnabled === false) return null;
  const caps = settings?.usagePaceCaps ?? DEFAULT_USAGE_PACE_CAPS;
  return caps[priorityGroupForPace(priority)];
}

/**
 * Resolves the shared quota account behind `instanceId`. Multiple instances signed into the same
 * driver + email share one cooldown bucket and the freshest usage reading among them.
 */
export function resolvePaceAccount(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: string | null | undefined,
): ResolvedPaceAccount | null {
  if (!instanceId) return null;
  const target = providers.find((provider) => provider.instanceId === instanceId);
  if (target === undefined) return null;
  const email = target.auth?.email?.trim().toLowerCase();
  const workspaceId = target.auth?.workspaceId?.trim().toLowerCase();
  const members = providers.filter((provider) => {
    if (provider.instanceId === target.instanceId) return true;
    if (email === undefined || email === "" || provider.driver !== target.driver) return false;
    if (provider.auth?.email?.trim().toLowerCase() !== email) return false;
    const memberWorkspaceId = provider.auth?.workspaceId?.trim().toLowerCase();
    return workspaceId === memberWorkspaceId;
  });
  const defined = members.flatMap((provider) =>
    provider.usageLimits === undefined ? [] : [provider.usageLimits],
  );
  const usable = defined.filter((limits) => limits.unavailable === undefined);
  const candidates = usable.length > 0 ? usable : defined;
  const limits = candidates.reduce<ServerProviderUsageLimits | undefined>(
    (freshest, candidate) =>
      freshest === undefined || Date.parse(candidate.checkedAt) > Date.parse(freshest.checkedAt)
        ? candidate
        : freshest,
    undefined,
  );
  return {
    accountKey: email
      ? workspaceId
        ? `${target.driver}:${email}:${workspaceId}`
        : `${target.driver}:${email}`
      : String(target.instanceId),
    driver: target.driver,
    provider: target,
    instanceIds: members.map((member) => member.instanceId),
    limits,
  };
}

const CLAUDE_SCOPED_PREFIX = "seven_day_";
const scopeToken = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_");

function windowAppliesToModel(
  provider: ServerProvider,
  window: ServerProviderUsageWindow,
  model: string | null | undefined,
): boolean {
  const { driver } = provider;
  if (model === undefined || model === null || model === "") {
    if (window.modelIds !== undefined || window.providerIds !== undefined) return false;
    if (driver === "claudeAgent" && window.id.startsWith(CLAUDE_SCOPED_PREFIX)) return false;
    return true;
  }
  if (window.modelIds !== undefined && !window.modelIds.includes(model)) return false;
  if (window.providerIds !== undefined && !window.providerIds.includes(model.split("/")[0] ?? "")) {
    return false;
  }
  if (driver === "claudeAgent" && window.id.startsWith(CLAUDE_SCOPED_PREFIX)) {
    return scopeToken(model).includes(window.id.slice(CLAUDE_SCOPED_PREFIX.length));
  }
  if (driver === "cursor") {
    const isAutoModel = /^(auto|default|grok|composer)/.test(model);
    if (window.id === "autoPercentUsed") return isAutoModel;
    if (window.id === "apiPercentUsed") return !isAutoModel;
  }
  if (driver === "opencode" && window.id.startsWith("go_")) {
    return model.startsWith("opencode-go/");
  }
  if (driver === "antigravity") {
    return antigravityWindowAppliesToModel(provider, window.id, model);
  }
  return true;
}

function isPaceableOrIdleWindow(window: ServerProviderUsageWindow): boolean {
  if (window.usedPercent >= 100) return true;
  if ((window.windowDurationMins ?? 0) <= 0) return false;
  if (window.resetsAt !== undefined) return true;
  return (
    (window.kind === "session" || window.kind === "weekly" || window.kind === "monthly") &&
    window.usedPercent === 0
  );
}

/**
 * Picks both the longest subscription cycle window (monthly if present, else weekly) and the
 * 5-hour/session window so a send must be within pace on both.
 */
function selectPaceGateWindows(
  provider: ServerProvider,
  limits: ServerProviderUsageLimits,
  model?: string | null,
): ReadonlyArray<ServerProviderUsageWindow> {
  const applicable = limits.windows.filter(
    (window) => windowAppliesToModel(provider, window, model) && isPaceableOrIdleWindow(window),
  );
  const monthly = applicable.filter((window) => window.kind === "monthly");
  const weekly = applicable.filter((window) => window.kind === "weekly");
  const session = applicable.filter((window) => window.kind === "session");
  const cycle = monthly.length > 0 ? monthly : weekly;
  return [...cycle, ...session];
}

/** How long before `kind`'s reset queued work may have spent everything; 0 with gating off. */
export function paceDrainMs(
  kind: ServerProviderUsageWindow["kind"],
  settings: UsagePaceSettings | null | undefined,
): number {
  if (settings?.usagePaceGateEnabled === false) return 0;
  if (kind !== "weekly" && kind !== "monthly") return 0;
  return (settings?.usagePaceDrainMinutes ?? DEFAULT_USAGE_PACE_DRAIN_MINUTES) * 60_000;
}

/** How often even pace may start again for `kind`, or null when it never does. */
export function paceRestartMs(
  kind: ServerProviderUsageWindow["kind"],
  settings: UsagePaceSettings | null | undefined,
): number | null {
  if (settings?.usagePaceGateEnabled === false) return null;
  if (kind !== "weekly" && kind !== "monthly") return null;
  return (settings?.usagePaceRestartHours ?? DEFAULT_USAGE_PACE_RESTART_HOURS) * 60 * 60_000;
}

const WINDOW_TIE_RANK: Readonly<Record<ServerProviderUsageWindow["kind"], number>> = {
  monthly: 3,
  weekly: 2,
  session: 1,
  other: 0,
};

/**
 * A cap is a share of the distance from even pace: +15 may spend 15% of what even pace has left,
 * -10 stays 10% under even pace. A lead that shrinks as the window runs out, unlike fixed points.
 */
function allowedPercentForCap(expectedPercent: number, capPercent: number): number {
  const allowed =
    capPercent >= 0
      ? expectedPercent + (capPercent / 100) * (100 - expectedPercent)
      : expectedPercent * (1 + capPercent / 100);
  return Math.max(0, Math.min(100, allowed));
}

export function evaluateUsagePaceGate(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly instanceId: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly priority: number | null | undefined;
  readonly nowMs: number;
  readonly settings: UsagePaceSettings | null | undefined;
  readonly pace?: PaceOptions | undefined;
  readonly maxUsageAgeMs?: number | undefined;
}): UsagePaceGateDecision {
  const account = resolvePaceAccount(input.providers, input.instanceId);
  if (account !== null) {
    if (account.provider.auth?.status === "unauthenticated") {
      return { status: "hold", reason: "provider-unauthenticated" };
    }
    if (
      !account.provider.enabled ||
      !account.provider.installed ||
      account.provider.status === "error"
    ) {
      return { status: "hold", reason: "provider-unavailable" };
    }
  }
  const capPercent = paceCapForPriority(input.priority, input.settings);
  if (capPercent === null) {
    return { status: "allow", reason: "unlimited" };
  }
  if (account === null) {
    return { status: "allow", reason: "no-quota" };
  }
  const { limits } = account;
  if (limits === undefined) {
    return QUOTA_CAPABLE_DRIVERS.has(account.driver)
      ? { status: "hold", reason: "usage-unavailable", capPercent }
      : { status: "allow", reason: "no-quota" };
  }
  if (limits.unavailable?.reason === "unsupported" || limits.needsUsageAccess === true) {
    return { status: "allow", reason: "no-quota" };
  }
  if (limits.unavailable?.reason === "probeFailed") {
    return { status: "hold", reason: "usage-unavailable", capPercent };
  }
  const windows = selectPaceGateWindows(account.provider, limits, input.model);
  if (windows.length === 0) {
    return { status: "allow", reason: "no-quota" };
  }
  const checkedAtMs = Date.parse(limits.checkedAt);
  const maxAgeMs = input.maxUsageAgeMs ?? USAGE_PACE_MAX_AGE_MS;
  if (!Number.isFinite(checkedAtMs) || input.nowMs - checkedAtMs > maxAgeMs) {
    return { status: "hold", reason: "usage-stale", capPercent };
  }

  let worst: { readonly window: UsagePaceBlockingWindow; readonly excess: number } | null = null;
  let headroomPercent = 100;
  for (const window of windows) {
    const resetMs = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
    // A snapshot taken before the window's reset time cannot prove post-reset headroom.
    if (Number.isFinite(resetMs) && input.nowMs >= resetMs && checkedAtMs < resetMs) {
      return { status: "hold", reason: "usage-stale", capPercent };
    }
    if (window.usedPercent === 0 && window.resetsAt === undefined) {
      continue;
    }
    const pace = { ...input.pace, drainMs: paceDrainMs(window.kind, input.settings) };
    const expectedPercentOf = (paced: ServerProviderUsageWindow) =>
      (elapsedShare(paced, input.nowMs, pace) ?? 1) * 100;
    const expectedPercent = expectedPercentOf(window);
    // A lead counts from the window's own pace. Counted from each restart it would renew every
    // few hours, and queued work could spend the whole limit early.
    const allowedPercent = Math.max(
      allowedPercentForCap(expectedPercentOf({ ...window, paceStart: undefined }), capPercent),
      allowedPercentForCap(expectedPercent, Math.min(capPercent, 0)),
    );
    const exceeded = window.usedPercent >= 100 || window.usedPercent > allowedPercent;
    if (!exceeded) {
      headroomPercent = Math.min(headroomPercent, allowedPercent - window.usedPercent);
      continue;
    }
    const excess = window.usedPercent - allowedPercent;
    const candidate: UsagePaceBlockingWindow = {
      id: window.id,
      kind: window.kind,
      label: window.label,
      usedPercent: window.usedPercent,
      expectedPercent,
      allowedPercent,
    };
    if (
      worst === null ||
      excess > worst.excess ||
      (excess === worst.excess && WINDOW_TIE_RANK[window.kind] > WINDOW_TIE_RANK[worst.window.kind])
    ) {
      worst = { window: candidate, excess };
    }
  }
  if (worst !== null) {
    return {
      status: "hold",
      reason: "over-pace",
      capPercent,
      blockingWindow: worst.window,
    };
  }
  return { status: "allow", reason: "under-pace", checkedAtMs, headroomPercent };
}
