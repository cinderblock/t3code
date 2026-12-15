import {
  CommandId,
  IsoDateTime,
  threadBlockReleased,
  type OrchestrationV2DomainEvent,
  type ThreadId,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as LinkedThreadState from "../peer/LinkedThreadState.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

class ThreadBlockServiceV2 extends Context.Service<
  ThreadBlockServiceV2,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ThreadBlockService/ThreadBlockServiceV2") {}

const RUN_STOPPED: ReadonlySet<string> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

/** The thread whose state this event can change for threads waiting on it, if any. */
function eventBlockerThreadId(event: OrchestrationV2DomainEvent): ThreadId | null {
  switch (event.type) {
    case "thread.settled":
    case "thread.archived":
    case "thread.deleted":
    case "thread.unblocked":
      return event.threadId;
    case "run.updated":
      return RUN_STOPPED.has(event.payload.status) ? event.threadId : null;
    default:
      return null;
  }
}

/** Releases every block that has run its course, or only those waiting on one thread. */
export const releaseBlockedThreads = Effect.fn("ThreadBlockServiceV2.release")(
  function* (blockerThreadId: ThreadId | undefined) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const linked = yield* LinkedThreadState.LinkedThreadState;
    const random = yield* SecureRandom.SecureRandom;
    const blocked = yield* projections.getBlockedThreads(blockerThreadId);
    const commandId = (kind: string, threadId: ThreadId) =>
      random
        .uuidV4()
        .pipe(Effect.map((uuid) => CommandId.make(`server:${kind}:${threadId}:${uuid}`)));
    const unblock = Effect.fn("ThreadBlockServiceV2.unblock")(function* (threadId: ThreadId) {
      yield* orchestrator.dispatch({
        type: "thread.unblock",
        commandId: yield* commandId("unblock", threadId),
        threadId,
        reason: "blocker",
      });
    });
    yield* Effect.forEach(
      blocked,
      (thread) =>
        Effect.gen(function* () {
          const block = thread.blockedOn;
          if (block.environmentId === undefined) {
            const blocker = yield* projections.getThreadShell(block.threadId);
            if (threadBlockReleased(block, blocker)) yield* unblock(thread.id);
            return;
          }
          const waiter = yield* projections.getThreadShell(thread.id);
          if (waiter === null) return;
          const state = yield* linked.read({
            waiter,
            environmentId: block.environmentId,
            threadId: block.threadId,
          });
          if (
            state.kind === "gone" ||
            (state.kind === "found" && threadBlockReleased(block, state.thread))
          ) {
            yield* unblock(thread.id);
            return;
          }
          // Recorded only when it changes, so polling a quiet blocker writes nothing.
          const unreachable = state.kind === "unreachable";
          if (unreachable === (block.unreachableSince !== undefined)) return;
          yield* orchestrator.dispatch({
            type: "thread.block.reachability",
            commandId: yield* commandId("block-reachability", thread.id),
            threadId: thread.id,
            unreachableSince: unreachable
              ? IsoDateTime.make(DateTime.formatIso(yield* DateTime.now))
              : null,
          });
        }),
      // A linked environment that doesn't answer holds only its own reads up.
      { concurrency: 8, discard: true },
    );
  },
  (effect) =>
    effect.pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("releasing blocked threads failed", { cause: Cause.pretty(cause) }),
      ),
    ),
);

export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const context = yield* Effect.context<
    | Orchestrator.OrchestratorV2
    | ProjectionStore.ProjectionStoreV2
    | LinkedThreadState.LinkedThreadState
    | SecureRandom.SecureRandom
  >();
  const sweeps = yield* makeDrainableWorker((blockerThreadId: ThreadId | undefined) =>
    releaseBlockedThreads(blockerThreadId).pipe(Effect.provide(context)),
  );

  const start: ThreadBlockServiceV2["Service"]["start"] = Effect.fn("ThreadBlockServiceV2.start")(
    function* () {
      // Catches what happened while the server was down, a blocker that vanished without an event,
      // and every blocker in a linked environment, which sends no events here.
      yield* forkParked(
        sweeps.enqueue(undefined).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid),
      );
      yield* forkParked(
        Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
          const blockerThreadId = eventBlockerThreadId(event);
          return blockerThreadId === null ? Effect.void : sweeps.enqueue(blockerThreadId);
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Thread block event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return { start, drain: sweeps.drain } satisfies ThreadBlockServiceV2["Service"];
});
