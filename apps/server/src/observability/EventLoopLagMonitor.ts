// Measures event-loop stalls as sleep overshoot. Opt-in: `T3_EVENT_LOOP_LAG_MS` (report
// threshold, `1` for the 250 ms default), `T3_DIAGNOSTICS_FILE` (append each stall as JSON).
// Writes its own file because backend stdout capture and the rotating trace lose the evidence.

// oxlint-disable-next-line effecttsgo/node-builtin-import -- diagnostic sink must not depend on the app's FileSystem layer or its logger
import * as NodeFS from "node:fs";
// node:os needs no suppression (no Effect equivalent, so the rule ignores it);
// adding one is itself a TS377000 warning that fails typecheck.
import * as NodeOS from "node:os";

import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

const SAMPLE_INTERVAL = Duration.millis(250);
const SAMPLE_INTERVAL_MS = Duration.toMillis(SAMPLE_INTERVAL);
const DEFAULT_THRESHOLD_MS = 250;

/** Stalls at or above this are worth a louder log line — a client probe times out around here. */
const SEVERE_THRESHOLD_MS = 5_000;

/**
 * High `selfCpuPct`: this process was busy. Low `selfCpuPct` with high `systemCpuPct`: the
 * backend was starved by something else. Measured over the stall's own window.
 */
interface CpuSnapshot {
  readonly selfUs: number;
  readonly busyMs: number;
  readonly totalMs: number;
}

function readCpuSnapshot(): CpuSnapshot {
  const self = process.cpuUsage();
  let busyMs = 0;
  let totalMs = 0;
  for (const cpu of NodeOS.cpus()) {
    const { user, nice, sys, irq, idle } = cpu.times;
    busyMs += user + nice + sys + irq;
    totalMs += user + nice + sys + irq + idle;
  }
  return { selfUs: self.user + self.system, busyMs, totalMs };
}

/** Percent of one core used by this process, and of all cores machine-wide. */
function cpuBetween(
  previous: CpuSnapshot,
  next: CpuSnapshot,
  elapsedMs: number,
): { selfCpuPct: number; systemCpuPct: number } {
  const selfMs = (next.selfUs - previous.selfUs) / 1000;
  const totalDelta = next.totalMs - previous.totalMs;
  const busyDelta = next.busyMs - previous.busyMs;
  return {
    selfCpuPct: elapsedMs > 0 ? Math.round((100 * selfMs) / elapsedMs) : 0,
    systemCpuPct: totalDelta > 0 ? Math.round((100 * busyDelta) / totalDelta) : 0,
  };
}

/**
 * Append one JSON line per stall. Synchronous and best-effort: a stall record
 * is worthless if writing it can itself fail the server, and the write happens
 * only when a stall already occurred, so it adds no cost to the healthy path.
 */
function appendDiagnostic(record: Record<string, unknown>): void {
  const file = process.env.T3_DIAGNOSTICS_FILE?.trim();
  if (!file) return;
  try {
    NodeFS.appendFileSync(file, `${JSON.stringify(record)}\n`);
  } catch {
    // Never let diagnostics break the process they are observing.
  }
}

function resolveThresholdMs(): number {
  const raw = process.env.T3_EVENT_LOOP_LAG_MS?.trim();
  if (!raw) return DEFAULT_THRESHOLD_MS;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_THRESHOLD_MS;
}

interface LagStats {
  readonly maxLagMs: number;
  readonly totalLagMs: number;
  readonly stallCount: number;
}

const ZERO_STATS: LagStats = { maxLagMs: 0, totalLagMs: 0, stallCount: 0 };

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    // A diagnostic that is on by default is a diagnostic nobody asked for; the
    // sampling is cheap, but the file it writes is not something a production
    // install should grow unprompted.
    const lagSetting = yield* Config.String("T3_EVENT_LOOP_LAG_MS").pipe(Config.withDefault(""));
    const diagnosticsFile = yield* Config.String("T3_DIAGNOSTICS_FILE").pipe(
      Config.withDefault(""),
    );
    if (!lagSetting.trim() && !diagnosticsFile.trim()) {
      return;
    }

    const thresholdMs = resolveThresholdMs();
    const statsRef = yield* Ref.make(ZERO_STATS);
    const startedAt = yield* Clock.currentTimeMillis;
    const lastRef = yield* Ref.make(startedAt);
    const cpuRef = yield* Ref.make(readCpuSnapshot());

    const sample = Effect.gen(function* () {
      yield* Effect.sleep(SAMPLE_INTERVAL);
      const now = yield* Clock.currentTimeMillis;
      const previous = yield* Ref.getAndSet(lastRef, now);
      // Sampled every tick, not only on a stall, so the CPU window matches the
      // stall window exactly instead of spanning the gap since the last stall.
      const previousCpu = yield* Ref.getAndSet(cpuRef, readCpuSnapshot());
      // Overshoot beyond the requested sleep is time the loop could not run timers.
      const lagMs = now - previous - SAMPLE_INTERVAL_MS;
      if (lagMs < thresholdMs) {
        return;
      }
      const cpu = cpuBetween(previousCpu, yield* Ref.get(cpuRef), now - previous);

      const stats = yield* Ref.updateAndGet(statsRef, (previous) => ({
        maxLagMs: Math.max(previous.maxLagMs, lagMs),
        totalLagMs: previous.totalLagMs + lagMs,
        stallCount: previous.stallCount + 1,
      }));
      const message =
        lagMs >= SEVERE_THRESHOLD_MS
          ? "Event loop blocked long enough to fail a client health check"
          : "Event loop stalled";
      const annotations = {
        lagMs: Math.round(lagMs),
        sinceStartupMs: Math.round(now - startedAt),
        maxLagMs: Math.round(stats.maxLagMs),
        totalStalledMs: Math.round(stats.totalLagMs),
        stallCount: stats.stallCount,
      };
      appendDiagnostic({
        // `now` is already Effect's clock reading; epoch millis avoids
        // constructing a Date inside Effect code (globalDateInEffect).
        tsEpochMs: Math.round(now),
        kind: "event-loop-stall",
        pid: process.pid,
        severe: lagMs >= SEVERE_THRESHOLD_MS,
        // Attribution: self high = our work; self low + system high = the
        // machine was contended and this process was starved.
        selfCpuPct: cpu.selfCpuPct,
        systemCpuPct: cpu.systemCpuPct,
        cpuCount: NodeOS.cpus().length,
        ...annotations,
      });
      yield* Effect.logWarning(message).pipe(Effect.annotateLogs(annotations));
    });

    yield* Effect.forkScoped(Effect.forever(sample));
    yield* Effect.logDebug("Event loop lag monitor started").pipe(
      Effect.annotateLogs({ thresholdMs, sampleIntervalMs: SAMPLE_INTERVAL_MS }),
    );
  }),
);
