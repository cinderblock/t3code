import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

export const RESET_TRIGGER_COOLDOWN_MS = 30_000;

type ResetTriggerSlot =
  | { readonly acquired: true; readonly token: number }
  | { readonly acquired: false; readonly nextAllowedAtMs: number };

interface PacerState {
  readonly nextAllowedAtMs: number;
  readonly previousAllowedAtMs: number;
  readonly token: number;
}

/**
 * Serializes quota-reset starts across auto-resume and window-reset queued messages so a reset
 * releases waiting threads one at a time instead of starting a thundering herd.
 */
export class ResetTriggerPacer extends Context.Service<
  ResetTriggerPacer,
  {
    readonly tryAcquire: Effect.Effect<ResetTriggerSlot>;
    /** Undoes a slot whose dispatch never started a run, if no newer slot replaced it. */
    readonly release: (token: number) => Effect.Effect<void>;
  }
>()("t3/scheduling/ResetTriggerPacer") {}

const make = Effect.gen(function* () {
  const state = yield* Ref.make<PacerState>({
    nextAllowedAtMs: Number.NEGATIVE_INFINITY,
    previousAllowedAtMs: Number.NEGATIVE_INFINITY,
    token: 0,
  });

  // In-memory gate checked inside worker loops; outer sweep/tick spans cover it.
  const tryAcquire: ResetTriggerPacer["Service"]["tryAcquire"] = Effect.flatMap(
    Clock.currentTimeMillis,
    (nowMs) =>
      Ref.modify(state, (current): readonly [ResetTriggerSlot, PacerState] => {
        if (nowMs < current.nextAllowedAtMs) {
          return [{ acquired: false, nextAllowedAtMs: current.nextAllowedAtMs }, current];
        }
        const token = current.token + 1;
        return [
          { acquired: true, token },
          {
            nextAllowedAtMs: nowMs + RESET_TRIGGER_COOLDOWN_MS,
            previousAllowedAtMs: current.nextAllowedAtMs,
            token,
          },
        ];
      }),
  );

  const release: ResetTriggerPacer["Service"]["release"] = Effect.fnUntraced(function* (
    token: number,
  ) {
    yield* Ref.update(state, (current) =>
      current.token === token
        ? { ...current, nextAllowedAtMs: current.previousAllowedAtMs }
        : current,
    );
  });

  return ResetTriggerPacer.of({ tryAcquire, release });
});

export const layer = Layer.effect(ResetTriggerPacer, make);
