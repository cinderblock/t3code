import { EnvironmentId, IsoDateTime, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  linkOriginIsFenced,
  type OrchestrationV2ThreadShell,
  type ThreadBlockUntil,
  threadBlockReleased,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpThreadReadResult } from "@t3tools/contracts/orchestratorMcp";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

/** What waiting on a thread needs to know about it, in the shape `threadBlockReleased` reads. */
export type AwaitedThread = NonNullable<Parameters<typeof threadBlockReleased>[1]> & {
  readonly title: string;
};

export type LinkedThreadReading =
  | { readonly kind: "found"; readonly thread: AwaitedThread }
  /** The linked environment answered that the thread doesn't exist there. */
  | { readonly kind: "gone" }
  /** No answer that says anything about the thread: offline, a lapsed link, a refusal. */
  | { readonly kind: "unreachable"; readonly reason: string };

/** The thread here that waits; reads go out with its modes as the limit. */
export type Waiter = Pick<
  OrchestrationV2ThreadShell,
  "id" | "runtimeMode" | "interactionMode" | "linkOrigin"
>;

export class LinkedThreadWaitError extends Schema.TaggedError<LinkedThreadWaitError>()(
  "LinkedThreadWaitError",
  { message: Schema.String },
) {}

/**
 * Reads a thread in a linked environment for a thread here that waits on it (a block or a
 * send-later trigger). Both poll the same blockers, so a read is shared for a few seconds.
 */
export class LinkedThreadState extends Context.Service<
  LinkedThreadState,
  {
    /** This environment, which a wait naming it treats as here. */
    readonly hereId: EnvironmentId;
    readonly read: (input: {
      readonly waiter: Waiter;
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<LinkedThreadReading>;
    /**
     * The last read without waiting for one, starting a fresh read in the background when it's
     * old. Undefined until the first read lands. For loops that must not stall on a slow peer.
     */
    readonly peek: (input: {
      readonly waiter: Waiter;
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<LinkedThreadReading | undefined>;
    /** Refuses a new wait that can't work or would end at once, so the agent or user hears why. */
    readonly checkNewWait: (input: {
      readonly waiter: Waiter;
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly until: ThreadBlockUntil;
      readonly now: DateTime.Utc;
    }) => Effect.Effect<void, LinkedThreadWaitError>;
  }
>()("t3/peer/LinkedThreadState") {}

const SHARED_READ_MS = 10_000;
const FORGET_MS = 60_000;

function awaitedThreadFromRead(read: OrchestratorMcpThreadReadResult): AwaitedThread {
  const { thread } = read;
  const latestRun = read.recentRuns.reduce<(typeof read.recentRuns)[number] | undefined>(
    (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
    undefined,
  );
  return {
    title: thread.title,
    archivedAt: thread.archived ? DateTime.makeUnsafe(thread.updatedAt) : null,
    // Shelved puts a thread aside unfinished, so a wait on it goes on.
    settledOverride: thread.settled && thread.shelved !== true ? "settled" : null,
    status: thread.status,
    latestRunCompletedAt:
      latestRun?.completedAt == null ? null : DateTime.makeUnsafe(latestRun.completedAt),
    blockedOn: thread.blockedOn ?? null,
  };
}

const LINKS_OFF: LinkedThreadReading = {
  kind: "unreachable",
  reason: "Linked environments are off.",
};

/** For tests that never wait on a linked thread: every one reads unreachable. */
export const layerWithoutLinks = Layer.succeed(
  LinkedThreadState,
  LinkedThreadState.of({
    hereId: EnvironmentId.make("environment-without-links"),
    read: Effect.fn("LinkedThreadState.read")(function* () {
      return yield* Effect.succeed(LINKS_OFF);
    }),
    peek: Effect.fn("LinkedThreadState.peek")(function* () {
      return yield* Effect.succeed(LINKS_OFF);
    }),
    checkNewWait: Effect.fn("LinkedThreadState.checkNewWait")(function* () {
      return yield* new LinkedThreadWaitError({ message: "Linked environments are off." });
    }),
  }),
);

const make = Effect.gen(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const scope = yield* Scope.Scope;
  const recent = new Map<string, { readonly at: number; readonly state: LinkedThreadReading }>();
  const lastKnown = new Map<string, LinkedThreadReading>();
  const lastAsked = new Map<string, number>();
  const refreshing = new Set<string>();

  const read: LinkedThreadState["Service"]["read"] = Effect.fn("LinkedThreadState.read")(
    function* ({ waiter, environmentId, threadId }) {
      const key = `${environmentId}\n${threadId}`;
      const now = yield* Clock.currentTimeMillis;
      const cached = recent.get(key);
      if (cached !== undefined && now - cached.at < SHARED_READ_MS) return cached.state;
      for (const [staleKey, entry] of recent) {
        if (now - entry.at >= SHARED_READ_MS) recent.delete(staleKey);
      }
      const state = yield* peers
        .call({
          environmentId,
          tool: "t3_thread_read",
          arguments: { threadId, limit: 1, runLimit: 1 },
          limits: { runtimeMode: waiter.runtimeMode, interactionMode: waiter.interactionMode },
          success: OrchestratorMcpThreadReadResult,
        })
        .pipe(
          Effect.map((result): LinkedThreadReading => ({
            kind: "found",
            thread: awaitedThreadFromRead(result),
          })),
          Effect.catch((failure): Effect.Effect<LinkedThreadReading> =>
            Effect.succeed(
              failure.code === "thread_not_found"
                ? { kind: "gone" }
                : { kind: "unreachable", reason: failure.message },
            ),
          ),
        );
      recent.set(key, { at: now, state });
      return state;
    },
  );

  const peek: LinkedThreadState["Service"]["peek"] = Effect.fn("LinkedThreadState.peek")(
    function* (input) {
      const key = `${input.environmentId}\n${input.threadId}`;
      const now = yield* Clock.currentTimeMillis;
      const cached = recent.get(key);
      const fresh = cached !== undefined && now - cached.at < SHARED_READ_MS;
      if (!fresh && !refreshing.has(key)) {
        refreshing.add(key);
        yield* read(input).pipe(
          Effect.tap((state) => Effect.sync(() => lastKnown.set(key, state))),
          Effect.ensuring(Effect.sync(() => refreshing.delete(key))),
          Effect.forkIn(scope),
        );
      }
      // Kept only while something still asks: a key nobody peeks for a minute is dropped.
      lastAsked.set(key, now);
      for (const [askedKey, askedAt] of lastAsked) {
        if (now - askedAt < FORGET_MS || refreshing.has(askedKey)) continue;
        lastAsked.delete(askedKey);
        lastKnown.delete(askedKey);
      }
      return fresh ? cached.state : lastKnown.get(key);
    },
  );

  const checkNewWait: LinkedThreadState["Service"]["checkNewWait"] = Effect.fn(
    "LinkedThreadState.checkNewWait",
  )(function* ({ waiter, environmentId, threadId, until, now }) {
    const refuse = (message: string) => new LinkedThreadWaitError({ message });
    // Work a link started below full access never uses this environment's links.
    if (waiter.linkOrigin != null && linkOriginIsFenced(waiter.linkOrigin)) {
      return yield* refuse(
        `This thread was started from ${waiter.linkOrigin.label} through a linked environment, so it can't wait on a thread in another linked environment.`,
      );
    }
    const state = yield* read({ waiter, environmentId, threadId });
    switch (state.kind) {
      case "gone":
        return yield* refuse(`Thread ${threadId} does not exist in that linked environment.`);
      case "unreachable":
        return yield* refuse(state.reason);
      case "found":
        break;
    }
    const block = { until, blockedAt: IsoDateTime.make(DateTime.formatIso(now)) };
    if (threadBlockReleased(block, state.thread)) {
      return yield* refuse(`Thread ${threadId} is already ${until}; there is nothing to wait for.`);
    }
    const back = state.thread.blockedOn;
    // Only the hop back here is checked; a longer chain through other machines isn't walked.
    if (back?.threadId === waiter.id && back.environmentId === hereId) {
      return yield* refuse(`Thread ${threadId} is already waiting on thread ${waiter.id}.`);
    }
  });

  return LinkedThreadState.of({ hereId, read, peek, checkNewWait });
});

export const layer = Layer.effect(LinkedThreadState, make);
