/**
 * Diagnostics for the client's shell stream (projects and threads), which otherwise drops stale or
 * orphaned events silently. Sequences are a min across projectors, so jumps are normal: report only
 * a view that shrinks or stops advancing. Sent via the desktop crash-log bridge (absent elsewhere).
 */

import * as Effect from "effect/Effect";

export interface ShellStreamDiagnostic {
  readonly event:
    | "shell-view-shrank"
    | "shell-event-discarded"
    | "shell-event-dropped"
    | "shell-subscribed"
    | "shell-applied";
  readonly environmentId: string;
  /** `snapshot`, `synchronized`, or the stream event's `kind`. */
  readonly itemKind: string;
  readonly itemSequence: number | null;
  readonly previousSequence: number | null;
  readonly nextSequence: number | null;
  readonly previousThreadCount: number | null;
  readonly nextThreadCount: number | null;
  readonly previousProjectCount: number | null;
  readonly nextProjectCount: number | null;
  readonly msSinceLoad: number;
}

/** Monotonic ms since this client loaded; 0 where `performance` is unavailable. */
const msSinceLoad = (): number =>
  typeof performance !== "undefined" ? Math.round(performance.now()) : 0;

const crashLogBridge = (): { send: (payload: unknown) => void } | undefined => {
  const candidate = (globalThis as { __t3CrashLog?: { send?: (payload: unknown) => void } })
    .__t3CrashLog;
  return typeof candidate?.send === "function"
    ? (candidate as { send: (payload: unknown) => void })
    : undefined;
};

export interface ShellTransition {
  readonly environmentId: string;
  readonly itemKind: string;
  readonly itemSequence: number | null;
  readonly previousSequence: number | null;
  readonly nextSequence: number | null;
  readonly previousThreadCount: number | null;
  readonly nextThreadCount: number | null;
  readonly previousProjectCount: number | null;
  readonly nextProjectCount: number | null;
  /** The event carried a sequence at or behind the cached snapshot, so the reducer ignored it. */
  readonly discardedAsStale: boolean;
  /** An incremental event arrived with no cached snapshot to apply it to, so it was dropped. */
  readonly droppedWithoutSnapshot: boolean;
}

/**
 * Reports only transitions that mean the view no longer matches the server: a lost thread or
 * project, an event ignored as at/behind the cursor, or an event with nothing to apply it to.
 */
export function classifyShellTransition(
  transition: ShellTransition,
): ShellStreamDiagnostic["event"] | null {
  if (transition.droppedWithoutSnapshot) {
    return "shell-event-dropped";
  }
  if (transition.discardedAsStale) {
    return "shell-event-discarded";
  }

  const { previousThreadCount, nextThreadCount, previousProjectCount, nextProjectCount } =
    transition;
  const threadsShrank =
    previousThreadCount !== null &&
    nextThreadCount !== null &&
    nextThreadCount < previousThreadCount;
  const projectsShrank =
    previousProjectCount !== null &&
    nextProjectCount !== null &&
    nextProjectCount < previousProjectCount;

  return threadsShrank || projectsShrank ? "shell-view-shrank" : null;
}

export const emitShellStreamDiagnostic = (transition: ShellTransition): Effect.Effect<void> =>
  Effect.sync(() => {
    const event = classifyShellTransition(transition);
    if (event === null) {
      return;
    }
    const record: ShellStreamDiagnostic = {
      event,
      environmentId: transition.environmentId,
      itemKind: transition.itemKind,
      itemSequence: transition.itemSequence,
      previousSequence: transition.previousSequence,
      nextSequence: transition.nextSequence,
      previousThreadCount: transition.previousThreadCount,
      nextThreadCount: transition.nextThreadCount,
      previousProjectCount: transition.previousProjectCount,
      nextProjectCount: transition.nextProjectCount,
      msSinceLoad: msSinceLoad(),
    };
    try {
      crashLogBridge()?.send({
        level: "warn",
        source: "shell-stream",
        message: `${record.event}: ${record.environmentId}`,
        data: record,
      });
    } catch {
      // A diagnostic must never break the stream it is observing.
    }
  });

/**
 * Heartbeat rate limit, so silence is distinguishable from a stream that delivered nothing. At
 * ~5 items a minute, the first item plus every tenth shows liveness without flooding `renderer.log`.
 */
export function shouldReportApplied(appliedCount: number): boolean {
  return appliedCount === 1 || appliedCount % 10 === 0;
}

export interface ShellAppliedReport {
  readonly environmentId: string;
  readonly itemKind: string;
  readonly appliedCount: number;
  readonly itemSequence: number | null;
  readonly nextSequence: number | null;
  readonly nextThreadCount: number | null;
  readonly nextProjectCount: number | null;
}

/** Heartbeat: the stream is alive and this is what the view looks like right now. */
export const emitShellAppliedDiagnostic = (report: ShellAppliedReport): Effect.Effect<void> =>
  Effect.sync(() => {
    if (!shouldReportApplied(report.appliedCount)) {
      return;
    }
    try {
      crashLogBridge()?.send({
        level: "warn",
        source: "shell-stream",
        message: `shell-applied: ${report.environmentId}`,
        data: { event: "shell-applied", ...report, msSinceLoad: msSinceLoad() },
      });
    } catch {
      // A diagnostic must never break the stream it is observing.
    }
  });

export interface ShellSubscribedReport {
  readonly environmentId: string;
  /** Resuming from a cached cursor, or asking for a complete snapshot. */
  readonly resumed: boolean;
  readonly cursorSequence: number | null;
  readonly cachedThreadCount: number | null;
}

/**
 * The subscription was (re)established.
 *
 * Without this there is no way to tell whether the shell stream was ever opened. A live
 * subscription emits no server span until it ends, so the server trace cannot answer it either.
 */
export const emitShellSubscribedDiagnostic = (report: ShellSubscribedReport): Effect.Effect<void> =>
  Effect.sync(() => {
    try {
      crashLogBridge()?.send({
        level: "warn",
        source: "shell-stream",
        message: `shell-subscribed: ${report.environmentId}`,
        data: { event: "shell-subscribed", ...report, msSinceLoad: msSinceLoad() },
      });
    } catch {
      // A diagnostic must never break the stream it is observing.
    }
  });
