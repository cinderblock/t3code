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
  | "pendingGuestMessageCount"
  | "interactionMode"
  | "latestRun"
  | "runtime"
  | "remoteWorking"
>;

export function isThreadWorking(thread: WorkingThreadInput): boolean {
  if ((thread.pendingGuestMessageCount ?? 0) > 0) return false;
  return isThreadRunWorking(thread);
}

/** Like `isThreadWorking`, but a pending guest request does not pause the run itself. */
export function isThreadRunWorking(thread: WorkingThreadInput): boolean {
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

/** Where an idle thread waits for an unsent message: its own send time, or something holding it back. */
export type WaitingShelf = "scheduled" | "held";
export type InboxShelf = "working" | WaitingShelf;

/**
 * The shelf a thread sits on instead of the inbox. Real work wins over an unsent message,
 * which starts no run, so idle checks (restarts, updates) never see it. A failed run stays
 * shelved (a message queued after a usage cap is the common case); a request for the user
 * does not.
 */
export function resolveThreadShelf(
  thread: WorkingThreadInput & Partial<Pick<EnvironmentThreadShell, "pendingGuestMessageCount">>,
  waiting: WaitingShelf | null,
): InboxShelf | null {
  if (isThreadWorking(thread)) return "working";
  return !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput &&
    thread.pendingSubagentRequest == null &&
    (thread.pendingGuestMessageCount ?? 0) === 0
    ? waiting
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

// Shells are immutable, so an unchanged row keeps its key while others stream updates.
const inboxKeys = new WeakMap<
  InboxThreadInput,
  { at: number | undefined; now: string; key: string }
>();

function inboxThreadSortKey(
  thread: InboxThreadInput,
  now: string,
  observedReturnAt?: number,
): string {
  const cached = inboxKeys.get(thread);
  if (cached !== undefined && cached.at === observedReturnAt && cached.now === now) {
    return cached.key;
  }
  const key = computeInboxThreadSortKey(thread, now, observedReturnAt);
  inboxKeys.set(thread, { at: observedReturnAt, now, key });
  return key;
}

function computeInboxThreadSortKey(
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
  const requestedAt = toSortableTimestamp(thread.latestRun?.requestedAt ?? undefined) ?? 0;
  const completedAt = toSortableTimestamp(thread.latestRun?.completedAt ?? undefined) ?? 0;
  const key = `${thread.environmentId}:${thread.id}:${formedAt}`;
  if (requestedAt > formedAt || completedAt > formedAt) return originReturns.get(key) ?? formedAt;
  const returnedAt = requestedAt > completedAt ? requestedAt : completedAt;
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
interface InboxTrackState {
  shelf: InboxShelf | null;
  /** Where the thread lands when `pending.deadline` passes. */
  target: InboxShelf | null;
  /** `completedAt` is the return time for a thread leaving Working, else null. */
  pending: { deadline: number; completedAt: number | null } | null;
  hasPlacement: boolean;
  archivedAt: string | null;
  deletedAt: string | null;
  pinnedAt: string | null;
  settledOverride: string | null;
  settledAt: string | null;
  snoozedAt: string | null;
  snoozedUntil: string | null;
  blockedAt: TrackedBlockedAt | null;
  activeOrderKey: string | null;
  endedAtIso: string | null;
  endedAt: number | null;
  orderedAt: string | null;
  epoch: number;
}

type TrackedBlockedAt = NonNullable<TrackedInboxThread["blockedOn"]>["blockedAt"];

const EMPTY_INBOX_RETURNS: ReadonlyMap<string, number> = new Map();

export function createInboxReturnTracker() {
  const keyOf = (thread: ThreadKeyInput) => `${thread.environmentId}:${thread.id}`;
  const states = new Map<string, InboxTrackState>();
  const returns = new Map<string, number>();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let version = 0;
  let observeEpoch = 0;
  let lastObservedShelves: ReadonlyMap<string, InboxShelf | null> | null = null;
  let lastObservedReturns: ReadonlyMap<string, number> | null = null;
  let lastObserved: {
    readonly shelf: (thread: WorkingThreadInput & ThreadKeyInput) => InboxShelf | null;
    readonly isWorking: (thread: WorkingThreadInput & ThreadKeyInput) => boolean;
    readonly returnedAt: (thread: ThreadKeyInput) => number | undefined;
  } | null = null;
  const untrackedShelf = (thread: WorkingThreadInput): InboxShelf | null =>
    isThreadWorking(thread) ? "working" : null;
  const now = () => {
    // oxlint-disable-next-line effecttsgo/global-date -- The grace deadline is wall-clock time shared by web and native clients.
    return Date.now();
  };
  const schedule = (knownNext?: number) => {
    let next = knownNext;
    if (next === undefined) {
      next = Infinity;
      for (const state of states.values()) {
        if (state.pending !== null && state.pending.deadline < next) next = state.pending.deadline;
      }
    }
    if (next === Infinity) {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      return;
    }
    clearTimeout(timer);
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
        lastObserved = null;
        lastObservedShelves = null;
        lastObservedReturns = null;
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
      waitingShelf?: (thread: ThreadKeyInput) => WaitingShelf | null,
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
        lastObserved = null;
        lastObservedShelves = null;
        lastObservedReturns = null;
        return {
          shelf: untrackedShelf,
          isWorking: isThreadWorking,
          returnedAt: () => undefined,
        };
      }
      observeEpoch += 1;
      const epoch = observeEpoch;
      const initialStateCount = states.size;
      let seenExisting = 0;
      let sawDuplicate = false;
      let shelvesChanged = false;
      let returnsChanged = false;
      let nextDeadline = Infinity;
      const at = now();
      let observedAt: string | undefined;
      for (let i = 0; i < threads.length; i += 1) {
        const thread = threads[i]!;
        const key = keyOf(thread);
        const previous = states.get(key);
        if (previous !== undefined) {
          if (previous.epoch === epoch) sawDuplicate = true;
          else seenExisting += 1;
        }
        const from = previous?.shelf ?? null;
        const actual = resolveThreadShelf(thread, waitingShelf?.(thread) ?? null);
        const hasPlacement = actual !== null || from !== null;
        const archivedAt = hasPlacement ? (thread.archivedAt ?? null) : null;
        const deletedAt = hasPlacement ? (thread.deletedAt ?? null) : null;
        const pinnedAt = hasPlacement ? (thread.pinnedAt ?? null) : null;
        const settledOverride = hasPlacement ? (thread.settledOverride ?? null) : null;
        const settledAt = hasPlacement ? (thread.settledAt ?? null) : null;
        const snoozedAt = hasPlacement ? (thread.snoozedAt ?? null) : null;
        const snoozedUntil = hasPlacement ? (thread.snoozedUntil ?? null) : null;
        const blockedAt = hasPlacement ? (thread.blockedOn?.blockedAt ?? null) : null;
        const activeOrderKey = hasPlacement ? (thread.activeOrderKey ?? null) : null;
        const completedAtIso = thread.latestRun?.completedAt ?? null;
        const endedAt =
          previous !== undefined && previous.endedAtIso === completedAtIso
            ? previous.endedAt
            : toSortableTimestamp(completedAtIso ?? undefined);
        let pending: { deadline: number; completedAt: number | null } | null = null;
        let completedAt: number | null = null;
        // Only shelf placement is held: execution state and attention requests stay authoritative.
        // Leaving Working holds even onto a waiting shelf, and a sent message holds until its run starts.
        if (previous !== undefined && from !== null && from !== actual && actual !== "working") {
          // Use the same completion time before and after reload. The grace delays display only.
          // Background work can return without a new completion, so keep its observed return time.
          completedAt =
            from !== "working"
              ? null
              : endedAt !== previous.endedAt
                ? endedAt
                : (previous.pending?.completedAt ?? null);
          const asksUser =
            thread.hasPendingApprovals ||
            thread.hasPendingUserInput ||
            thread.pendingSubagentRequest != null ||
            (thread.pendingGuestMessageCount ?? 0) > 0;
          // A failure or plan it waited with is no news when its message goes out.
          const actionable =
            asksUser ||
            (from === "working" &&
              ((thread.interactionMode === "plan" && thread.hasActionableProposedPlan) ||
                thread.runtime?.lastError != null ||
                thread.latestRun?.status === "failed"));
          const moved =
            !previous.hasPlacement ||
            previous.archivedAt !== archivedAt ||
            previous.deletedAt !== deletedAt ||
            previous.pinnedAt !== pinnedAt ||
            previous.settledOverride !== settledOverride ||
            previous.settledAt !== settledAt ||
            previous.snoozedAt !== snoozedAt ||
            previous.snoozedUntil !== snoozedUntil ||
            previous.blockedAt !== blockedAt ||
            previous.activeOrderKey !== activeOrderKey;
          const excluded =
            thread.archivedAt != null ||
            thread.deletedAt != null ||
            thread.pinnedAt != null ||
            thread.settledOverride === "settled" ||
            effectiveSnoozed(thread, {
              // oxlint-disable-next-line effecttsgo/global-date -- Snooze checks compare wall-clock ISO times.
              now: (observedAt ??= new Date(at).toISOString()),
            }) ||
            effectiveBlocked(thread);
          // A run that ended long ago has no continuation coming, so leaving Working is not held.
          // A run end already seen while the thread kept working (background subagents) is not stale.
          const endedLongAgo =
            from === "working" &&
            endedAt !== null &&
            endedAt <= at - STALE_EXIT_MS &&
            previous.endedAt !== endedAt;
          if (!actionable && !moved && !excluded && !endedLongAgo) {
            pending = {
              deadline: previous.pending?.deadline ?? at + WORKING_EXIT_GRACE_MS,
              completedAt,
            };
          }
        }
        const held = pending !== null && pending.deadline > at;
        const shelf = held ? from : actual;
        if (from !== null && shelf === null) {
          const returnTime = completedAt ?? at;
          if (returns.get(key) !== returnTime) {
            returns.set(key, returnTime);
            returnsChanged = true;
          }
        }
        // A move seen after the return replaces it, whatever the client and server clocks say.
        const orderedAt = thread.activeOrderAt ?? null;
        if (previous !== undefined && previous.orderedAt !== orderedAt) {
          if (returns.delete(key)) returnsChanged = true;
        }
        const nextPending = held ? pending : null;
        if (nextPending !== null && nextPending.deadline < nextDeadline) {
          nextDeadline = nextPending.deadline;
        }
        if (previous === undefined) {
          shelvesChanged = true;
          states.set(key, {
            shelf,
            target: actual,
            pending: nextPending,
            hasPlacement,
            archivedAt,
            deletedAt,
            pinnedAt,
            settledOverride,
            settledAt,
            snoozedAt,
            snoozedUntil,
            blockedAt,
            activeOrderKey,
            endedAtIso: completedAtIso,
            endedAt,
            orderedAt,
            epoch,
          });
        } else {
          if (previous.shelf !== shelf) shelvesChanged = true;
          previous.shelf = shelf;
          previous.target = actual;
          previous.pending = nextPending;
          previous.hasPlacement = hasPlacement;
          previous.archivedAt = archivedAt;
          previous.deletedAt = deletedAt;
          previous.pinnedAt = pinnedAt;
          previous.settledOverride = settledOverride;
          previous.settledAt = settledAt;
          previous.snoozedAt = snoozedAt;
          previous.snoozedUntil = snoozedUntil;
          previous.blockedAt = blockedAt;
          previous.activeOrderKey = activeOrderKey;
          previous.endedAtIso = completedAtIso;
          previous.endedAt = endedAt;
          previous.orderedAt = orderedAt;
          previous.epoch = epoch;
        }
      }
      if (seenExisting < initialStateCount) {
        for (const [key, state] of states) {
          if (state.epoch !== epoch) {
            states.delete(key);
            shelvesChanged = true;
            if (returns.delete(key)) returnsChanged = true;
          }
        }
      }
      schedule(sawDuplicate ? undefined : nextDeadline);
      if (lastObserved !== null && !shelvesChanged && !returnsChanged) {
        return lastObserved;
      }
      const observedShelves =
        lastObservedShelves !== null && !shelvesChanged
          ? lastObservedShelves
          : (() => {
              const map = new Map<string, InboxShelf | null>();
              for (const [key, state] of states) map.set(key, state.shelf);
              return map;
            })();
      const observedReturns =
        lastObservedReturns !== null && !returnsChanged
          ? lastObservedReturns
          : returns.size === 0
            ? EMPTY_INBOX_RETURNS
            : new Map(returns);
      lastObservedShelves = observedShelves;
      lastObservedReturns = observedReturns;
      const shelf = (thread: WorkingThreadInput & ThreadKeyInput) => {
        const observed = observedShelves.get(keyOf(thread));
        return observed === undefined ? untrackedShelf(thread) : observed;
      };
      lastObserved = {
        shelf,
        isWorking: (thread) => shelf(thread) === "working",
        returnedAt: (thread) => observedReturns.get(keyOf(thread)),
      };
      return lastObserved;
    },
    isWorking: (thread: WorkingThreadInput & ThreadKeyInput) => {
      const state = states.get(keyOf(thread));
      return state === undefined ? isThreadWorking(thread) : state.shelf === "working";
    },
    returnedAt: (thread: ThreadKeyInput) => returns.get(keyOf(thread)),
  };
}
