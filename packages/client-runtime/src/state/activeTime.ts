// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- The tracker runs on UI events, outside an Effect runtime.
import {
  type ActivityIntervalReport,
  ACTIVITY_RECORD_MAX_INTERVALS,
} from "@t3tools/contracts/activity";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/** Without input for this long, the user has stepped away. */
const ACTIVE_TIME_IDLE_MS = 5 * 60_000;
/** Watching a reply stream needs no input, so a running thread waits longer. */
const ACTIVE_TIME_STREAMING_IDLE_MS = 15 * 60_000;
/**
 * An open interval is sent this often, so a crash or a closed tab loses at most this much, and
 * scripts/t3-busy.mjs sees someone who just sat down this soon.
 */
const ACTIVE_TIME_CHECKPOINT_MS = 60_000;
/** Unsent intervals kept per environment while it can't be reached. */
const MAX_PENDING_PER_ENVIRONMENT = 500;
// Route changes on load show a thread for a few milliseconds before settling on it.
const MIN_INTERVAL_MS = 1_000;

export interface ActiveTimeTrackerOptions {
  readonly now: () => number;
  readonly newId: () => string;
  /** Whether this environment records active time ("Record active time" in its settings). */
  readonly isEnabled: (environmentId: EnvironmentId) => boolean;
  /** Resolves true once the environment stored them; false keeps them for the next send. */
  readonly send: (
    environmentId: EnvironmentId,
    intervals: ReadonlyArray<ActivityIntervalReport>,
  ) => Promise<boolean>;
}

interface OpenInterval {
  readonly id: string;
  readonly ref: ScopedThreadRef;
  readonly startedAtMs: number;
}

/**
 * Time a thread was in front of the user: shown in a focused, visible window or screen, with
 * input within the idle limit. Each interval ends when the thread stops being shown or at the
 * idle limit after the last input. One tracker per window or app.
 */
export function createActiveTimeTracker(options: ActiveTimeTrackerOptions) {
  let viewing: ScopedThreadRef | null = null;
  let streaming = false;
  let lastInputMs = options.now();
  let open: OpenInterval | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let checkpointTimer: ReturnType<typeof setInterval> | undefined;
  const pending = new Map<EnvironmentId, Map<string, ActivityIntervalReport>>();
  const sending = new Set<EnvironmentId>();

  const idleMs = () => (streaming ? ACTIVE_TIME_STREAMING_IDLE_MS : ACTIVE_TIME_IDLE_MS);
  const iso = (ms: number) => new Date(ms).toISOString();

  const queue = (interval: OpenInterval, endedAtMs: number) => {
    if (endedAtMs - interval.startedAtMs < MIN_INTERVAL_MS) return;
    const environmentId = interval.ref.environmentId;
    if (!options.isEnabled(environmentId)) return;
    const reports = pending.get(environmentId) ?? new Map<string, ActivityIntervalReport>();
    reports.set(interval.id, {
      id: interval.id,
      threadId: interval.ref.threadId,
      startedAt: iso(interval.startedAtMs),
      endedAt: iso(endedAtMs),
    });
    while (reports.size > MAX_PENDING_PER_ENVIRONMENT) {
      reports.delete(reports.keys().next().value!);
    }
    pending.set(environmentId, reports);
    flushEnvironment(environmentId);
  };

  const flushEnvironment = (environmentId: EnvironmentId) => {
    if (sending.has(environmentId)) return;
    const reports = pending.get(environmentId);
    if (reports === undefined || reports.size === 0) return;
    const batch = [...reports.values()].slice(0, ACTIVITY_RECORD_MAX_INTERVALS);
    sending.add(environmentId);
    void options
      .send(environmentId, batch)
      .catch(() => false)
      .then((stored) => {
        sending.delete(environmentId);
        if (!stored) return;
        const current = pending.get(environmentId);
        // An interval re-queued with a later end while this send ran stays for the next one.
        for (const report of batch) {
          if (current?.get(report.id) === report) current.delete(report.id);
        }
        if (current !== undefined && current.size > 0) flushEnvironment(environmentId);
      });
  };

  const stopTimers = () => {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    if (checkpointTimer !== undefined) clearInterval(checkpointTimer);
    idleTimer = undefined;
    checkpointTimer = undefined;
  };

  const close = (endedAtMs: number) => {
    if (open === null) return;
    const closed = open;
    open = null;
    stopTimers();
    queue(closed, endedAtMs);
  };

  // Input only moves `lastInputMs`; the timer re-reads it when it fires, so pointer moves cost
  // no timer churn.
  const armIdle = () => {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = setTimeout(
      () => {
        idleTimer = undefined;
        const deadline = lastInputMs + idleMs();
        if (deadline > options.now()) armIdle();
        else close(deadline);
      },
      Math.max(0, lastInputMs + idleMs() - options.now()),
    );
  };

  const openIfActive = () => {
    const now = options.now();
    if (open !== null || viewing === null) return;
    if (now - lastInputMs >= idleMs() || !options.isEnabled(viewing.environmentId)) return;
    open = { id: options.newId(), ref: viewing, startedAtMs: now };
    armIdle();
    checkpointTimer = setInterval(() => {
      if (open !== null) queue(open, options.now());
    }, ACTIVE_TIME_CHECKPOINT_MS);
  };

  const sameThread = (left: ScopedThreadRef | null, right: ScopedThreadRef | null) =>
    left?.environmentId === right?.environmentId && left?.threadId === right?.threadId;

  return {
    /** The thread shown in a focused, visible window or screen; null when none is. */
    setViewing(ref: ScopedThreadRef | null) {
      if (sameThread(viewing, ref)) return;
      close(options.now());
      viewing = ref;
      openIfActive();
    },
    /** Whether the viewed thread is running, which lengthens the idle limit. */
    setStreaming(value: boolean) {
      if (streaming === value) return;
      streaming = value;
      if (open !== null) armIdle();
      else openIfActive();
    },
    /** A key press, pointer move, scroll or touch. */
    noteInput() {
      lastInputMs = options.now();
      if (open === null) openIfActive();
    },
    /** Sends the open interval as it stands, as when the page is about to go away. */
    checkpoint() {
      if (open !== null) queue(open, options.now());
    },
    dispose() {
      close(options.now());
    },
  };
}

export type ActiveTimeTracker = ReturnType<typeof createActiveTimeTracker>;
