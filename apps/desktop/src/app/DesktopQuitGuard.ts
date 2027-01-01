import type { DesktopActiveWorkThread, DesktopQuitDecision } from "@t3tools/contracts/ipc";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * Holds what each window reports as active work on the environments this app hosts, and the
 * pending answer while a quit waits on the user.
 */
export class DesktopQuitGuard extends Context.Service<
  DesktopQuitGuard,
  {
    readonly setActiveWork: (
      senderId: number,
      threads: ReadonlyArray<DesktopActiveWorkThread>,
    ) => Effect.Effect<void>;
    readonly forgetSender: (senderId: number) => Effect.Effect<void>;
    /** For synchronous Electron handlers (`close`, `query-session-end`) that must decide inline. */
    readonly hasActiveWorkNow: () => boolean;
    /** Answers `quit` at once when nothing is active; otherwise waits for `resolve` or for the work to end. */
    readonly beginConfirm: Effect.Effect<Deferred.Deferred<DesktopQuitDecision>>;
    readonly resolve: (decision: DesktopQuitDecision) => Effect.Effect<void>;
    /** The OS is ending the session; later confirmations answer `quit` without asking. */
    readonly endSession: Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopQuitGuard") {}

export const make = Effect.sync(() => {
  const bySender = new Map<number, ReadonlyArray<DesktopActiveWorkThread>>();
  let pending: Deferred.Deferred<DesktopQuitDecision> | null = null;
  let sessionEnding = false;

  const hasActiveWorkNow = () => {
    for (const threads of bySender.values()) {
      if (threads.length > 0) return true;
    }
    return false;
  };

  const resolve = (decision: DesktopQuitDecision) =>
    Effect.suspend(() => {
      const current = pending;
      if (current === null) return Effect.void;
      pending = null;
      return Deferred.succeed(current, decision).pipe(Effect.asVoid);
    });

  const settleIfIdle = Effect.suspend(() =>
    pending !== null && !hasActiveWorkNow() ? resolve("quit") : Effect.void,
  );

  return DesktopQuitGuard.of({
    setActiveWork: Effect.fn("DesktopQuitGuard.setActiveWork")(function* (senderId, threads) {
      bySender.set(senderId, threads);
      yield* settleIfIdle;
    }),
    forgetSender: Effect.fn("DesktopQuitGuard.forgetSender")(function* (senderId) {
      bySender.delete(senderId);
      yield* settleIfIdle;
    }),
    hasActiveWorkNow,
    beginConfirm: Effect.gen(function* () {
      if (pending !== null) return pending;
      const deferred = yield* Deferred.make<DesktopQuitDecision>();
      if (sessionEnding || !hasActiveWorkNow()) {
        yield* Deferred.succeed(deferred, "quit");
        return deferred;
      }
      pending = deferred;
      return deferred;
    }),
    resolve,
    endSession: Effect.suspend(() => {
      sessionEnding = true;
      return resolve("quit");
    }),
  });
});

export const layer = Layer.effect(DesktopQuitGuard, make);
