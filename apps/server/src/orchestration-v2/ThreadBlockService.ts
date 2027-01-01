import { CommandId, IsoDateTime, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isShelvedThread,
  threadBlockReleased,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Notification,
  type OrchestrationV2ThreadBlock,
} from "@t3tools/contracts/orchestrationV2";
import { reportLabel } from "@t3tools/provider-core/server/notification";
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
import * as PendingQueuedThreads from "../queue/PendingQueuedThreads.ts";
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

/** How the wait ended, for the agent that continues and for the row the user sees. */
function blockReleaseNotice(
  block: OrchestrationV2ThreadBlock,
  blocker: LinkedThreadState.AwaitedThread | null,
): { readonly text: string; readonly notification: OrchestrationV2Notification } {
  const [ended, outcome] = ((): readonly [string, OrchestrationV2Notification["outcome"]] => {
    if (blocker === null) return ["was deleted", "cancelled"];
    if (blocker.archivedAt !== null) return ["was archived", "cancelled"];
    if (blocker.settledOverride === "settled" && !isShelvedThread(blocker))
      return ["was settled", "completed"];
    if (blocker.status === "failed") return ["failed", "failed"];
    if (blocker.status === "interrupted" || blocker.status === "cancelled")
      return ["was stopped before it finished", "cancelled"];
    return ["finished", "completed"];
  })();
  const title = blocker === null ? undefined : reportLabel(blocker.title);
  const where = block.environmentId === undefined ? "" : ` environmentId ${block.environmentId}`;
  const read = `t3_thread_read threadId ${block.threadId}${where}`;
  const next =
    blocker === null
      ? "Continue where you left off if you can do so without it."
      : outcome === "completed"
        ? `Continue where you left off. If you need its result, read it with ${read}.`
        : `Read what it got done with ${read}, then continue where you left off if you still can.`;
  return {
    text: `The thread this one was waiting on${title === undefined ? "" : `, "${title}",`} ${ended}. ${next}`,
    notification: {
      source: { kind: "system" },
      outcome,
      summary: `Thread${title === undefined ? "" : ` "${title}"`} ${ended}`,
    },
  };
}

/** Releases every block that has run its course, or only those waiting on one thread. */
export const releaseBlockedThreads = Effect.fn("ThreadBlockServiceV2.release")(
  function* (blockerThreadId: ThreadId | undefined) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const linked = yield* LinkedThreadState.LinkedThreadState;
    const pendingQueued = yield* PendingQueuedThreads.PendingQueuedThreads;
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
    const tellToContinue = Effect.fn("ThreadBlockServiceV2.tellToContinue")(function* (
      threadId: ThreadId,
      block: OrchestrationV2ThreadBlock,
      blocker: LinkedThreadState.AwaitedThread | null,
    ) {
      if (block.continueWhenDone === false) return false;
      const waiter = yield* projections.getThreadShell(threadId);
      if (
        waiter === null ||
        waiter.latestRunId === null ||
        // It waits on the user too, so the release only brings it back to them.
        waiter.pendingRuntimeRequest !== null ||
        // A turn would hit the same limit; usage recovery continues the thread.
        (waiter.status === "failed" && waiter.lastErrorClass === "usage_limit") ||
        (yield* pendingQueued.sendsWhenReleased(threadId, block))
      ) {
        return false;
      }
      const key = `${threadId}:${block.blockedAt}`;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:block-continue:${key}`),
        threadId,
        messageId: MessageId.make(`message:block-continue:${key}`),
        ...blockReleaseNotice(block, blocker),
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        releasesBlockSetAt: block.blockedAt,
        createdBy: "agent",
        creationSource: "server",
      });
      return true;
    });
    const release = Effect.fn("ThreadBlockServiceV2.releaseThread")(function* (
      threadId: ThreadId,
      block: OrchestrationV2ThreadBlock,
      blocker: LinkedThreadState.AwaitedThread | null,
    ) {
      const continued = yield* tellToContinue(threadId, block, blocker).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("telling an unblocked thread to continue failed", {
              threadId,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(false)),
        ),
      );
      if (!continued) yield* unblock(threadId);
    });
    yield* Effect.forEach(
      blocked,
      (thread) =>
        Effect.gen(function* () {
          const block = thread.blockedOn;
          if (block.environmentId === undefined) {
            const blocker = yield* projections.getThreadShell(block.threadId);
            if (threadBlockReleased(block, blocker)) yield* release(thread.id, block, blocker);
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
            yield* release(thread.id, block, state.kind === "found" ? state.thread : null);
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
    | PendingQueuedThreads.PendingQueuedThreads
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
