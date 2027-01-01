import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadBlock } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { buildThreadActionMenuItems } from "../components/threadActionMenu.logic";
import { buildThreadChipContextMenuItems } from "../components/threadChipContextMenu.logic";
import { resolveBlockCurrentThreadState, validBlockUntils } from "./threadBlock";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const NOW = "2026-12-08T18:00:00.000Z";

function makeShell(overrides: {
  id: string;
  environmentId?: EnvironmentId;
  status?: "idle" | "running" | "completed" | "failed";
  archivedAt?: string | null;
  settledOverride?: "settled" | "active" | null;
  blockedOn?: OrchestrationV2ThreadBlock | null;
  hasPendingApprovals?: boolean;
  latestRunCompletedAt?: string | null;
}): EnvironmentThreadShell {
  const status = overrides.status ?? "idle";
  const archivedAt = overrides.archivedAt ?? null;
  const settledOverride = overrides.settledOverride ?? null;
  const blockedOn = overrides.blockedOn ?? null;
  const latestRunCompletedAt =
    overrides.latestRunCompletedAt != null
      ? DateTime.makeUnsafe(overrides.latestRunCompletedAt)
      : null;
  return {
    id: ThreadId.make(overrides.id),
    environmentId: overrides.environmentId ?? ENV_A,
    archivedAt,
    settledOverride,
    blockedOn,
    hasPendingApprovals: overrides.hasPendingApprovals ?? false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    source: {
      archivedAt: archivedAt ? DateTime.makeUnsafe(archivedAt) : null,
      settledOverride,
      status,
      latestRunCompletedAt,
      blockedOn,
      pendingRuntimeRequest: null,
    },
  } as unknown as EnvironmentThreadShell;
}

describe("threadBlock", () => {
  it("picks finished for running or blocked targets and settled for idle targets", () => {
    const running = makeShell({ id: "running", status: "running" });
    expect(validBlockUntils(running, NOW)).toEqual({
      canWaitUntilFinished: true,
      canWaitUntilSettled: true,
      defaultUntil: "finished",
    });

    const idle = makeShell({ id: "idle", status: "completed" });
    expect(validBlockUntils(idle, NOW)).toEqual({
      canWaitUntilFinished: false,
      canWaitUntilSettled: true,
      defaultUntil: "settled",
    });

    const chained = makeShell({
      id: "chained",
      status: "idle",
      blockedOn: {
        threadId: ThreadId.make("other"),
        until: "finished",
        blockedAt: IsoDateTime.make(NOW),
      },
    });
    expect(validBlockUntils(chained, NOW)).toEqual({
      canWaitUntilFinished: true,
      canWaitUntilSettled: true,
      defaultUntil: "finished",
    });

    const settled = makeShell({ id: "settled", status: "completed", settledOverride: "settled" });
    expect(validBlockUntils(settled, NOW).defaultUntil).toBeNull();
  });

  it("rejects self, cross-environment, settled targets, and dependency cycles", () => {
    const current = makeShell({ id: "a", status: "idle" });
    const otherRunning = makeShell({ id: "b", status: "running" });
    const lookup = () => null;

    expect(
      resolveBlockCurrentThreadState({
        currentThread: current,
        candidateBlocker: current,
        nowIso: NOW,
        supportsBlocking: true,
        lookupThread: lookup,
      }),
    ).toBeNull();

    expect(
      resolveBlockCurrentThreadState({
        currentThread: current,
        candidateBlocker: makeShell({ id: "b", environmentId: ENV_B, status: "running" }),
        nowIso: NOW,
        supportsBlocking: true,
        lookupThread: lookup,
      }),
    ).toBeNull();

    const cycleB = makeShell({
      id: "b",
      status: "idle",
      blockedOn: {
        threadId: ThreadId.make("c"),
        until: "finished",
        blockedAt: IsoDateTime.make(NOW),
      },
    });
    const cycleC = makeShell({
      id: "c",
      status: "idle",
      blockedOn: {
        threadId: ThreadId.make("a"),
        until: "finished",
        blockedAt: IsoDateTime.make(NOW),
      },
    });
    expect(
      resolveBlockCurrentThreadState({
        currentThread: current,
        candidateBlocker: cycleB,
        nowIso: NOW,
        supportsBlocking: true,
        lookupThread: (id) => (id === cycleC.id ? cycleC : null),
      }),
    ).toBeNull();

    expect(
      resolveBlockCurrentThreadState({
        currentThread: current,
        candidateBlocker: otherRunning,
        nowIso: NOW,
        supportsBlocking: true,
        lookupThread: lookup,
      }),
    ).toEqual({
      canBlockNow: true,
      canWaitUntilFinished: true,
      canWaitUntilSettled: true,
      defaultUntil: "finished",
      activeUntil: null,
    });
  });

  it("builds sidebar and inline chip block actions with reverse unblock state", () => {
    const sidebarItems = buildThreadActionMenuItems({
      canOperate: true,
      branch: null,
      isPinned: false,
      priority: null,
      isSettled: false,
      isShelved: false,
      autoSettleEnabled: true,
      isSnoozed: false,
      canSnoozeNow: true,
      isBlocked: false,
      blockCurrentThread: {
        canBlockNow: true,
        canWaitUntilFinished: false,
        canWaitUntilSettled: true,
        activeUntil: "settled",
      },
      isRegeneratingTitle: false,
      isRunning: false,
      hasCompletedRun: true,
      supports: {
        settlement: true,
        shelving: false,
        autoSettleOptOut: false,
        snooze: true,
        blocking: true,
        pinning: true,
        priority: true,
        titleRegeneration: true,
      },
      snoozePresets: [],
    });
    const blockCurrent = sidebarItems.find((item) => item.id === "block-current");
    expect(blockCurrent?.label).toBe("Current thread waits on this");
    expect(
      blockCurrent?.children?.map((child) => [child.id, child.disabled, child.checked]),
    ).toEqual([
      ["block-current:finished", true, false],
      ["block-current:settled", false, true],
      ["unblock-current", undefined, undefined],
    ]);

    const chipIdle = buildThreadChipContextMenuItems({
      canOperate: true,
      blockCurrentThread: {
        canBlockNow: true,
        canWaitUntilFinished: false,
        canWaitUntilSettled: true,
        activeUntil: null,
      },
    });
    expect(chipIdle.map((item) => item.id)).toEqual([
      "open",
      "block-settled",
      "copy-thread",
      "copy-thread-id",
    ]);

    const chipActive = buildThreadChipContextMenuItems({
      canOperate: true,
      blockCurrentThread: {
        canBlockNow: true,
        canWaitUntilFinished: true,
        canWaitUntilSettled: true,
        activeUntil: "finished",
      },
    });
    expect(chipActive.map((item) => [item.id, item.checked])).toEqual([
      ["open", undefined],
      ["block-finished", true],
      ["block-settled", false],
      ["unblock", undefined],
      ["copy-thread", undefined],
      ["copy-thread-id", undefined],
    ]);
  });
});
