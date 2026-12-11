// oxlint-disable effecttsgo/global-timers -- Shelf placement timers run in web and native clients, outside an Effect runtime.
import type { SidebarInboxSortDirections } from "@t3tools/contracts/settings";
import { threadRuntimeIsActive, type EnvironmentThreadShell } from "./models.ts";
import {
  activeOrderKeyAt,
  activeSortKeys,
  sortActiveThreadsByOrderKey,
  type ActiveOrder,
  toSortableTimestamp,
} from "./threadSort.ts";
import {
  effectiveBlocked,
  effectiveSnoozed,
  threadWokeAt,
  type ThreadSnoozeShell,
} from "./threadSettled.ts";

type WorkingThreadInput = Pick<
  EnvironmentThreadShell,
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "interactionMode"
  | "latestRun"
  | "runtime"
  | "remoteWorking"
>;

export function isThreadWorking(thread: WorkingThreadInput): boolean {
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return false;
  if (thread.pendingSubagentRequest != null) return false;
  if (thread.remoteWorking) return true;
  if (!threadRuntimeIsActive(thread.runtime) && thread.runtime?.status !== "idle") return false;
  const run = thread.latestRun;
  const runSettled =
    run !== null &&
    run.status !== "preparing" &&
    run.status !== "queued" &&
    run.status !== "starting" &&
    run.status !== "running" &&
    run.status !== "waiting" &&
    thread.runtime?.activeRunId !== run.runId;
  return !(thread.interactionMode === "plan" && thread.hasActionableProposedPlan && runSettled);
}

export type InboxShelf = "working" | "scheduled";

/**
 * The shelf a thread sits on instead of the inbox. Real work wins over a scheduled message,
 * which starts no run, so idle checks (restarts, updates) never see it. A failed run stays
 * scheduled (a message queued after a usage cap is the common case); a request for the user
 * does not.
 */
export function resolveThreadShelf(
  thread: WorkingThreadInput & Partial<Pick<EnvironmentThreadShell, "pendingGuestMessageCount">>,
  scheduled: boolean,
): InboxShelf | null {
  if (isThreadWorking(thread)) return "working";
  return scheduled &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput &&
    thread.pendingSubagentRequest == null &&
    (thread.pendingGuestMessageCount ?? 0) === 0
    ? "scheduled"
    : null;
}

/**
 * A thread its own client is launching reads as preparing until its first run lands.
 * The server commits the thread before its run, so the list would otherwise place it twice.
 */
export function asLaunchingThread<T extends EnvironmentThreadShell>(thread: T): T {
  if (thread.latestRun !== null || thread.runtime !== null) return thread;
  return {
    ...thread,
    runtime: {
      status: "preparing",
      activeRunId: null,
      providerInstanceId: thread.providerInstanceId,
      providerName: null,
      lastError: null,
      updatedAt: thread.updatedAt,
    },
  };
}

type InboxThreadInput = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "createdAt" | "unsettledAt" | "latestRun"
> &
  ThreadSnoozeShell & { readonly priority?: number | null | undefined } & Partial<
    Pick<EnvironmentThreadShell, "activeOrderKey" | "activeOrderAt" | "archivedAt" | "group">
  >;

export function inboxPriorityGroup(
  priority: number | null | undefined,
): keyof SidebarInboxSortDirections {
  if (priority == null || priority === 0) return "normal";
  return priority > 0 ? "high" : "low";
}

/** One step through high / normal / low. Finer levels only come from agents;
    stepping moves them into the named range, never further out. */
export function stepThreadPriority(
  priority: number | null | undefined,
  delta: 1 | -1,
): number | null {
  const current = priority ?? 0;
  const clamped = Math.max(-1, Math.min(1, current + delta));
  const next = delta > 0 ? Math.max(current, clamped) : Math.min(current, clamped);
  return next === 0 ? null : next;
}

const ORDER_CLOCK_SKEW_MS = 60_000;

function inboxThreadSortKey(
  thread: InboxThreadInput,
  now: string,
  observedReturnAt?: number,
): string {
  const returnedAt = Math.max(
    toSortableTimestamp(thread.createdAt) ?? 0,
    toSortableTimestamp(thread.unsettledAt ?? undefined) ?? 0,
    toSortableTimestamp(thread.latestRun?.requestedAt ?? undefined) ?? 0,
    toSortableTimestamp(thread.latestRun?.completedAt ?? undefined) ?? 0,
    toSortableTimestamp(threadWokeAt(thread, { now }) ?? undefined) ?? 0,
  );
  // The tracker drops an observed return when it sees a later move, so one still here is newer
  // than the move. Comparing it to the stamp would mix two clocks.
  return (
    (observedReturnAt === undefined ? arrangedInboxKey(thread, returnedAt) : null) ??
    activeOrderKeyAt(Math.max(returnedAt, observedReturnAt ?? 0))
  );
}

function arrangedInboxKey(thread: InboxThreadInput, returnedAt: number): string | null {
  const orderedAt = toSortableTimestamp(thread.activeOrderAt ?? undefined);
  // No stamp: saved before Working allowed moves, or by a server too old to stamp. Sort by return.
  if (thread.activeOrderKey == null || orderedAt === null || returnedAt > orderedAt) return null;
  // A midpoint above the first row can sort years into the future. A later return must beat it.
  // The margin keeps a drop above a fresh return in place when the two servers' clocks differ.
  const top = activeOrderKeyAt(orderedAt + ORDER_CLOCK_SKEW_MS);
  return thread.activeOrderKey < top ? top : thread.activeOrderKey;
}

/** Active order with the Working section on: a thread goes to the top when it returns. */
export function inboxActiveOrder<T extends InboxThreadInput>(
  now: string,
  observedReturnAt?: (thread: T) => number | undefined,
): ActiveOrder<T> {
  return {
    key: (thread) => inboxThreadSortKey(thread, now, observedReturnAt?.(thread)),
    arrangedKey: arrangedInboxKey,
    originAt: inboxOriginAt,
  };
}

// The run a group's first thread last returned from before the group formed, by thread and
// formation time. One entry per group seen, so it stays small.
const originReturns = new Map<string, number>();

// The shell keeps only the latest run, so a run after the group formed hides the earlier return.
// This client then uses the return it saw before. A client that never saw it uses the formation
// time: the latest place the thread could have had, and exact when it opened the child mid-run.
function inboxOriginAt(thread: InboxThreadInput, formedAt: number): number {
  const run = [thread.latestRun?.requestedAt, thread.latestRun?.completedAt].map(
    (at) => toSortableTimestamp(at ?? undefined) ?? 0,
  );
  const key = `${thread.environmentId}:${thread.id}:${formedAt}`;
  if (run.some((at) => at > formedAt)) return originReturns.get(key) ?? formedAt;
  const returnedAt = Math.max(...run);
  if (formedAt !== Number.POSITIVE_INFINITY) originReturns.set(key, returnedAt);
  return returnedAt;
}

/** Higher priority first; within a priority, upstream's Active order (a thread goes to the top
    when it returns, unless moved since), reversed when that priority group sorts oldest first. */
export function sortInboxThreadsByReturn<T extends InboxThreadInput>(
  threads: readonly T[],
  directions: SidebarInboxSortDirections,
  now: string,
  observedReturnAt?: (thread: T) => number | undefined,
  context?: readonly T[],
): T[] {
  const order = inboxActiveOrder(now, observedReturnAt);
  const byPriority = new Map<number, T[]>();
  for (const thread of threads) {
    const priority = thread.priority ?? 0;
    const bucket = byPriority.get(priority);
    if (bucket === undefined) byPriority.set(priority, [thread]);
    else bucket.push(thread);
  }
  return [...byPriority.keys()]
    .sort((left, right) => right - left)
    .flatMap((priority) => {
      const bucket = byPriority.get(priority)!;
      if (directions[inboxPriorityGroup(priority)] === "newest_first") {
        return sortActiveThreadsByOrderKey(bucket, order, context);
      }
      // Oldest first flips the order keys only, so ties keep the same id order either way.
      const keys = activeSortKeys(bucket, order, context);
      return [...bucket].sort((left, right) => {
        const leftKey = keys.get(left)!;
        const rightKey = keys.get(right)!;
        return (
          (leftKey < rightKey ? 1 : leftKey > rightKey ? -1 : 0) ||
          left.id.localeCompare(right.id) ||
          (left.environmentId ?? "").localeCompare(right.environmentId ?? "")
        );
      });
    });
}

type WorkingSortInput = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "createdAt" | "latestRun" | "latestUserAuthoredMessageAt"
>;

export function sortWorkingThreadsBySend<T extends WorkingSortInput>(threads: readonly T[]): T[] {
  const timestamps = new Map(
    threads.map((thread) => [
      thread,
      Math.max(
        toSortableTimestamp(thread.createdAt) ?? 0,
        toSortableTimestamp(
          (thread.latestUserAuthoredMessageAt === undefined
            ? thread.latestRun?.requestedAt
            : thread.latestUserAuthoredMessageAt) ?? undefined,
        ) ?? 0,
      ),
    ]),
  );
  return sortNewestFirst(threads, timestamps);
}

function sortNewestFirst<T extends Pick<EnvironmentThreadShell, "id" | "environmentId">>(
  threads: readonly T[],
  timestamps: ReadonlyMap<T, number>,
): T[] {
  return [...threads].sort(
    (left, right) =>
      timestamps.get(right)! - timestamps.get(left)! ||
      left.id.localeCompare(right.id) ||
      left.environmentId.localeCompare(right.environmentId),
  );
}

type TrackedInboxThread = WorkingThreadInput &
  InboxThreadInput &
  Partial<
    Pick<
      EnvironmentThreadShell,
      | "archivedAt"
      | "deletedAt"
      | "pinnedAt"
      | "settledOverride"
      | "settledAt"
      | "snoozedAt"
      | "snoozedUntil"
      | "blockedOn"
      | "pendingGuestMessageCount"
    >
  >;

type ThreadKeyInput = Pick<EnvironmentThreadShell, "environmentId" | "id">;

/**
 * How long a thread that stopped working keeps reading as working. An orchestrator
 * run can end moments before its continuation starts, so clients wait this long
 * before treating the thread as done.
 */
const WORKING_EXIT_GRACE_MS = 2_000;

/**
 * A run that ended this long ago has no continuation about to start, so its thread gets no
 * grace. A client sees this for work that ended while it was closed or disconnected; the
 * margin is wide so a client clock that runs ahead of the server does not cancel the grace.
 */
const STALE_EXIT_MS = 60_000;

/**
 * Keep one at module scope so placement survives routes that unmount the list. Call
 * `observe` when the shells or the snapshot version change, or with null while the beta
 * is off. Its result stays fixed, so a list built from it can be cached.
 */
export function createInboxReturnTracker() {
  const keyOf = (thread: ThreadKeyInput) => `${thread.environmentId}:${thread.id}`;
  const states = new Map<
    string,
    {
      shelf: InboxShelf | null;
      /** Where the thread lands when `pending.deadline` passes. */
      target: InboxShelf | null;
      /** `completedAt` is the return time for a thread leaving Working, else null. */
      pending: { deadline: number; completedAt: number | null } | null;
      placement: string | null;
      endedAt: number | null;
      orderedAt: string | null;
    }
  >();
  const returns = new Map<string, number>();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let version = 0;
  const untrackedShelf = (thread: WorkingThreadInput): InboxShelf | null =>
    isThreadWorking(thread) ? "working" : null;
  const now = () => {
    // oxlint-disable-next-line effecttsgo/global-date -- The grace deadline is wall-clock time shared by web and native clients.
    return Date.now();
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = undefined;
    let next = Infinity;
    for (const state of states.values()) {
      if (state.pending !== null) next = Math.min(next, state.pending.deadline);
    }
    if (next === Infinity) return;
    timer = setTimeout(
      () => {
        const at = now();
        for (const [key, state] of states) {
          if (state.pending !== null && state.pending.deadline <= at) {
            state.shelf = state.target;
            if (state.shelf === null) returns.set(key, state.pending.completedAt ?? at);
            state.pending = null;
          }
        }
        schedule();
        version++;
        for (const listener of listeners) listener();
      },
      Math.max(0, next - now()),
    );
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => version,
    observe(
      threads: readonly TrackedInboxThread[] | null,
      isScheduled?: (thread: ThreadKeyInput) => boolean,
    ): {
      readonly shelf: (thread: WorkingThreadInput & ThreadKeyInput) => InboxShelf | null;
      readonly isWorking: (thread: WorkingThreadInput & ThreadKeyInput) => boolean;
      readonly returnedAt: (thread: ThreadKeyInput) => number | undefined;
    } {
      if (threads === null) {
        clearTimeout(timer);
        timer = undefined;
        states.clear();
        returns.clear();
        return {
          shelf: untrackedShelf,
          isWorking: isThreadWorking,
          returnedAt: () => undefined,
        };
      }
      const present = new Set<string>();
      const at = now();
      // oxlint-disable-next-line effecttsgo/global-date -- Snooze checks compare wall-clock ISO times.
      const observedAt = new Date(at).toISOString();
      for (const thread of threads) {
        const key = keyOf(thread);
        present.add(key);
        const previous = states.get(key);
        const from = previous?.shelf ?? null;
        const actual = resolveThreadShelf(thread, isScheduled?.(thread) === true);
        const placement =
          actual !== null || from !== null
            ? JSON.stringify([
                thread.archivedAt,
                thread.deletedAt,
                thread.pinnedAt,
                thread.settledOverride,
                thread.settledAt,
                thread.snoozedAt,
                thread.snoozedUntil,
                thread.blockedOn?.blockedAt,
                thread.activeOrderKey,
              ])
            : null;
        const asksUser =
          thread.hasPendingApprovals ||
          thread.hasPendingUserInput ||
          thread.pendingSubagentRequest != null ||
          (thread.pendingGuestMessageCount ?? 0) > 0;
        // A failure or plan it sat in Scheduled with is no news when its message goes out.
        const actionable =
          asksUser ||
          (from !== "scheduled" &&
            ((thread.interactionMode === "plan" && thread.hasActionableProposedPlan) ||
              thread.runtime?.lastError != null ||
              thread.latestRun?.status === "failed"));
        const moved = previous !== undefined && previous.placement !== placement;
        const excluded =
          thread.archivedAt != null ||
          thread.deletedAt != null ||
          thread.pinnedAt != null ||
          thread.settledOverride === "settled" ||
          effectiveSnoozed(thread, { now: observedAt }) ||
          effectiveBlocked(thread);
        // Only shelf placement is held: execution state and attention requests stay authoritative.
        // Leaving Working holds even onto Scheduled, and a sent message holds until its run starts.
        // A run that ended long ago has no continuation coming, so leaving Working is not held.
        const endedAt = toSortableTimestamp(thread.latestRun?.completedAt ?? undefined);
        // A run end already seen while the thread kept working (background subagents) is not stale.
        const endedLongAgo =
          from === "working" &&
          endedAt !== null &&
          endedAt <= at - STALE_EXIT_MS &&
          previous?.endedAt !== endedAt;
        // Use the same completion time before and after reload. The grace delays display only.
        // Background work can return without a new completion, so keep its observed return time.
        const completedAt =
          from !== "working"
            ? null
            : endedAt !== previous?.endedAt
              ? endedAt
              : (previous?.pending?.completedAt ?? null);
        const pending =
          from !== null &&
          from !== actual &&
          actual !== "working" &&
          !actionable &&
          !moved &&
          !excluded &&
          !endedLongAgo
            ? { deadline: previous?.pending?.deadline ?? at + WORKING_EXIT_GRACE_MS, completedAt }
            : null;
        const held = pending !== null && pending.deadline > at;
        const shelf = held ? from : actual;
        if (from !== null && shelf === null) returns.set(key, completedAt ?? at);
        // A move seen after the return replaces it, whatever the client and server clocks say.
        const orderedAt = thread.activeOrderAt ?? null;
        if (previous !== undefined && previous.orderedAt !== orderedAt) returns.delete(key);
        states.set(key, {
          shelf,
          target: actual,
          pending: held ? pending : null,
          placement,
          endedAt,
          orderedAt,
        });
      }
      for (const key of states.keys()) {
        if (!present.has(key)) {
          states.delete(key);
          returns.delete(key);
        }
      }
      schedule();
      const observedShelves = new Map<string, InboxShelf | null>();
      states.forEach((state, key) => observedShelves.set(key, state.shelf));
      const observedReturns = new Map(returns);
      const shelf = (thread: WorkingThreadInput & ThreadKeyInput) => {
        const observed = observedShelves.get(keyOf(thread));
        return observed === undefined ? untrackedShelf(thread) : observed;
      };
      return {
        shelf,
        isWorking: (thread) => shelf(thread) === "working",
        returnedAt: (thread) => observedReturns.get(keyOf(thread)),
      };
    },
    isWorking: (thread: WorkingThreadInput & ThreadKeyInput) => {
      const state = states.get(keyOf(thread));
      return state === undefined ? isThreadWorking(thread) : state.shelf === "working";
    },
    returnedAt: (thread: ThreadKeyInput) => returns.get(keyOf(thread)),
  };
}
