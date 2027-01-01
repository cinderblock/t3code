import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { threadBlockReleased, type ThreadBlockUntil } from "@t3tools/contracts/orchestrationV2";

export interface ThreadBlockUntilAvailability {
  readonly canWaitUntilFinished: boolean;
  readonly canWaitUntilSettled: boolean;
  readonly defaultUntil: ThreadBlockUntil | null;
}

export interface BlockCurrentThreadState {
  readonly canBlockNow: boolean;
  readonly canWaitUntilFinished: boolean;
  readonly canWaitUntilSettled: boolean;
  readonly defaultUntil: ThreadBlockUntil;
  readonly activeUntil: ThreadBlockUntil | null;
}

/** Whether waiting for `blocker` to stop working (`until: "finished"`) is currently valid. */
export function canWaitUntilThreadFinishes(
  blocker: Pick<EnvironmentThreadShell, "source">,
): boolean {
  // `threadBlockReleased` only compares `blockedAt` for `until: "settled"` failures.
  return !threadBlockReleased({ until: "finished", blockedAt: "" }, blocker.source);
}

/** Which `until` choices the server will accept right now for waiting on `blocker`. */
export function validBlockUntils(
  blocker: Pick<EnvironmentThreadShell, "source">,
  nowIso: string,
): ThreadBlockUntilAvailability {
  const canWaitUntilFinished = canWaitUntilThreadFinishes(blocker);
  const canWaitUntilSettled = !threadBlockReleased(
    { until: "settled", blockedAt: nowIso },
    blocker.source,
  );
  return {
    canWaitUntilFinished,
    canWaitUntilSettled,
    defaultUntil: canWaitUntilFinished ? "finished" : canWaitUntilSettled ? "settled" : null,
  };
}

/** True when `blocker` already waits on `waitingThreadId`, directly or through other threads. */
export function wouldBlockCreateCycle(
  waitingThreadId: ThreadId,
  blocker: Pick<EnvironmentThreadShell, "id" | "blockedOn">,
  lookupBlocker: (threadId: ThreadId) => Pick<EnvironmentThreadShell, "blockedOn"> | null,
): boolean {
  const visited = new Set<ThreadId>([blocker.id]);
  let next = blocker.blockedOn?.threadId;
  while (next !== undefined && !visited.has(next)) {
    if (next === waitingThreadId) return true;
    visited.add(next);
    next = lookupBlocker(next)?.blockedOn?.threadId;
  }
  return false;
}

/**
 * Whether `currentThread` can be linked to wait on `candidateBlocker`, and which wait modes apply.
 * Returns null when the relationship does not apply (same thread, other environment, settled, cycle).
 */
export function resolveBlockCurrentThreadState(input: {
  readonly currentThread: EnvironmentThreadShell | null;
  readonly candidateBlocker: EnvironmentThreadShell | null;
  readonly nowIso: string;
  readonly supportsBlocking: boolean;
  readonly lookupThread: (threadId: ThreadId) => Pick<EnvironmentThreadShell, "blockedOn"> | null;
}): BlockCurrentThreadState | null {
  const { currentThread, candidateBlocker, nowIso, supportsBlocking, lookupThread } = input;
  if (!supportsBlocking || currentThread === null || candidateBlocker === null) return null;
  if (currentThread.environmentId !== candidateBlocker.environmentId) return null;
  if (currentThread.id === candidateBlocker.id) return null;
  if (currentThread.archivedAt !== null || currentThread.settledOverride === "settled") return null;
  const availability = validBlockUntils(candidateBlocker, nowIso);
  if (availability.defaultUntil === null) return null;
  if (wouldBlockCreateCycle(currentThread.id, candidateBlocker, lookupThread)) return null;
  const activeUntil =
    currentThread.blockedOn?.threadId === candidateBlocker.id
      ? currentThread.blockedOn.until
      : null;
  return {
    canBlockNow: canSnooze(currentThread, { now: nowIso }),
    canWaitUntilFinished: availability.canWaitUntilFinished,
    canWaitUntilSettled: availability.canWaitUntilSettled,
    defaultUntil: availability.defaultUntil,
    activeUntil,
  };
}
