import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

export const RESET_TRIGGER_COOLDOWN_MS = 30_000;
const PRIORITY_YIELD_MS = 5_000;
// Drops a source's waiting priority if it stops reporting, preventing deadlock.
const WAITING_TTL_MS = 60_000;

type ResetTriggerSlot =
  | { readonly acquired: true; readonly token: number }
  | { readonly acquired: false; readonly nextAllowedAtMs: number };

interface WaitingSource {
  readonly priority: number;
  readonly updatedAtMs: number;
}

interface PacerState {
  readonly nextAllowedAtMs: number;
  readonly previousAllowedAtMs: number;
  readonly token: number;
  readonly waiting: ReadonlyMap<string, WaitingSource>;
}

/**
 * Serializes quota-reset starts across auto-resume and window-reset queued messages so a reset
 * releases waiting threads one at a time, highest thread priority first.
 */
export class ResetTriggerPacer extends Context.Service<
  ResetTriggerPacer,
  {
    /** Records the highest priority currently waiting in `source`, or `null` when idle. */
    readonly setWaitingPriority: (source: string, priority: number | null) => Effect.Effect<void>;
    readonly tryAcquire: (source: string, priority: number) => Effect.Effect<ResetTriggerSlot>;
    /** Undoes a slot whose dispatch never started a run, if no newer slot replaced it. */
    readonly release: (token: number) => Effect.Effect<void>;
  }
>()("t3/scheduling/ResetTriggerPacer") {}

const make = Effect.gen(function* () {
  const state = yield* Ref.make<PacerState>({
    nextAllowedAtMs: Number.NEGATIVE_INFINITY,
    previousAllowedAtMs: Number.NEGATIVE_INFINITY,
    token: 0,
    waiting: new Map(),
  });

  // In-memory gate checked inside worker loops; outer sweep/tick spans cover it.
  const setWaitingPriority: ResetTriggerPacer["Service"]["setWaitingPriority"] = Effect.fnUntraced(
    function* (source: string, priority: number | null) {
      const nowMs = yield* Clock.currentTimeMillis;
      yield* Ref.update(state, (current) => {
        const waiting = new Map(current.waiting);
        if (priority === null) {
          waiting.delete(source);
        } else {
          waiting.set(source, { priority, updatedAtMs: nowMs });
        }
        return { ...current, waiting };
      });
    },
  );

  const tryAcquire: ResetTriggerPacer["Service"]["tryAcquire"] = Effect.fnUntraced(function* (
    source: string,
    priority: number,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    return yield* Ref.modify(state, (current): readonly [ResetTriggerSlot, PacerState] => {
      if (nowMs < current.nextAllowedAtMs) {
        return [{ acquired: false, nextAllowedAtMs: current.nextAllowedAtMs }, current];
      }
      for (const [otherSource, entry] of current.waiting) {
        if (
          otherSource !== source &&
          nowMs - entry.updatedAtMs <= WAITING_TTL_MS &&
          entry.priority > priority
        ) {
          return [{ acquired: false, nextAllowedAtMs: nowMs + PRIORITY_YIELD_MS }, current];
        }
      }
      const token = current.token + 1;
      return [
        { acquired: true, token },
        {
          ...current,
          nextAllowedAtMs: nowMs + RESET_TRIGGER_COOLDOWN_MS,
          previousAllowedAtMs: current.nextAllowedAtMs,
          token,
        },
      ];
    });
  });

  const release: ResetTriggerPacer["Service"]["release"] = Effect.fnUntraced(function* (
    token: number,
  ) {
    yield* Ref.update(state, (current) =>
      current.token === token
        ? { ...current, nextAllowedAtMs: current.previousAllowedAtMs }
        : current,
    );
  });

  return ResetTriggerPacer.of({ setWaitingPriority, tryAcquire, release });
});

export const layer = Layer.effect(ResetTriggerPacer, make);
