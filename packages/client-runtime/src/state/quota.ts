import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { QueuedMessage, QueuedMessageStreamEvent } from "@t3tools/contracts/queuedMessage";
import type { ThreadUsageInput } from "@t3tools/contracts/quota";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerProvider } from "@t3tools/contracts/server";
import { providersWithLimits } from "@t3tools/shared/usageLimits";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";

import type { WaitingShelf } from "./threadInbox.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { SnoozeUsageResets } from "./threadSettled.ts";

/**
 * Fork state behind the usage meters, queued messages and reset snoozes. Live
 * limits ride on `ServerProvider.usageLimits`; this module adds the history
 * read, the queued-message RPCs, and helpers over those limits.
 */

const ACCOUNT_WIDE_LABELS = new Set(["session", "weekly", "monthly", "primary", "secondary"]);
const ACCOUNT_WIDE_IDS = new Set(["five_hour", "seven_day", "primary", "secondary"]);
const KIND_LABELS = new Set([...ACCOUNT_WIDE_LABELS, "5-hour"]);

/**
 * The model a window is scoped to, or null for an account-wide window: the
 * label without its kind. Claude puts the kind first (`Weekly · Fable`),
 * Antigravity last (`Gemini · Weekly`); a label that is only a kind is
 * account-wide.
 */
export function windowScopeName(window: ServerProviderUsageWindow): string | null {
  if (ACCOUNT_WIDE_IDS.has(window.id)) return null;
  const scope = window.label
    .split(" · ")
    .filter((part) => !KIND_LABELS.has(part.toLowerCase()))
    .join(" · ");
  return scope === "" ? null : scope;
}

/**
 * When the account behind one provider instance next resets its account-wide
 * session and weekly windows. Instances signed in to the same login share
 * limits, so the freshest snapshot among them wins.
 */
export function usageResetsForInstance(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: string | null | undefined,
): SnoozeUsageResets {
  const withLimits = providersWithLimits(providers);
  const target = withLimits.find((provider) => provider.instanceId === instanceId);
  if (target === undefined) return {};
  const email = target.auth.email?.trim().toLowerCase();
  const limits = withLimits
    .filter(
      (provider) =>
        provider === target ||
        (email !== undefined &&
          email !== "" &&
          provider.driver === target.driver &&
          provider.auth.email?.trim().toLowerCase() === email),
    )
    .flatMap((provider) => (provider.usageLimits === undefined ? [] : [provider.usageLimits]))
    .reduce((freshest, candidate) =>
      Date.parse(candidate.checkedAt) > Date.parse(freshest.checkedAt) ? candidate : freshest,
    );
  const resetOf = (kind: ServerProviderUsageWindow["kind"]) =>
    limits.windows.find((window) => window.kind === kind && windowScopeName(window) === null)
      ?.resetsAt;
  return { session: resetOf("session"), weekly: resetOf("weekly") };
}

/** A message with its own send time is scheduled until that time passes and usage pace holds it. */
export function queuedMessageShelf(
  message: Pick<QueuedMessage, "trigger" | "paceHeldSince">,
): WaitingShelf {
  return message.trigger.type === "at" && message.paceHeldSince === undefined
    ? "scheduled"
    : "held";
}

/**
 * The shelf for each thread with a message still waiting to send, by `${environmentId}:${threadId}`.
 * Held wins over scheduled: it can go out at any moment, while a scheduled one has a known time.
 */
export function waitingThreadShelves(
  environmentId: string,
  messages: ReadonlyArray<Pick<QueuedMessage, "threadId" | "status" | "trigger" | "paceHeldSince">>,
): ReadonlyMap<string, WaitingShelf> {
  const shelves = new Map<string, WaitingShelf>();
  for (const message of messages) {
    if (message.status !== "pending") continue;
    const key = `${environmentId}:${message.threadId}`;
    if (shelves.get(key) !== "held") shelves.set(key, queuedMessageShelf(message));
  }
  return shelves;
}

export interface QueuedMessagesProjection {
  readonly messages: ReadonlyArray<QueuedMessage>;
}

function applyQueuedMessageEvent(
  current: Option.Option<QueuedMessagesProjection>,
  event: QueuedMessageStreamEvent,
): Option.Option<QueuedMessagesProjection> {
  switch (event._tag) {
    case "snapshot":
      return Option.some({ messages: event.messages });
    case "upserted": {
      const messages = Option.match(current, {
        onNone: () => [] as ReadonlyArray<QueuedMessage>,
        onSome: (projection) => projection.messages,
      });
      const withoutMessage = messages.filter((message) => message.id !== event.message.id);
      return Option.some({ messages: [...withoutMessage, event.message] });
    }
    case "removed":
      return Option.map(current, (projection) => ({
        messages: projection.messages.filter((message) => message.id !== event.id),
      }));
  }
}

function projectQueuedMessages(
  current: Option.Option<QueuedMessagesProjection>,
  event: QueuedMessageStreamEvent,
): readonly [Option.Option<QueuedMessagesProjection>, ReadonlyArray<QueuedMessagesProjection>] {
  const next = applyQueuedMessageEvent(current, event);
  return [next, Option.toArray(next)];
}

export function createUsageEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options: {
    /** An atom that changes when the thread may have spent more, such as a run completing. */
    readonly threadUsageChanged?: (thread: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => Atom.Atom<unknown>;
  } = {},
) {
  const { threadUsageChanged } = options;
  return {
    usageHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:usage:history",
      tag: WS_METHODS.usageGetHistory,
      staleTimeMs: 60_000,
    }),
    threadUsage: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:usage:thread",
      tag: WS_METHODS.usageGetThreadUsage,
      staleTimeMs: 60_000,
      ...(threadUsageChanged === undefined
        ? {}
        : {
            refreshTrigger: (target: {
              readonly environmentId: EnvironmentId;
              readonly input: ThreadUsageInput;
            }) =>
              threadUsageChanged({
                environmentId: target.environmentId,
                threadId: target.input.threadId,
              }),
          }),
    }),
    enqueueMessage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:queue:enqueue",
      tag: WS_METHODS.queueEnqueueMessage,
    }),
    updateQueuedMessage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:queue:update",
      tag: WS_METHODS.queueUpdateMessage,
    }),
    cancelQueuedMessage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:queue:cancel",
      tag: WS_METHODS.queueCancelMessage,
    }),
    discardQueuedMessage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:queue:discard",
      tag: WS_METHODS.queueDiscardMessage,
    }),
    sendNowQueuedMessage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:queue:send-now",
      tag: WS_METHODS.queueSendNowMessage,
    }),
    requeueQueuedMessage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:queue:requeue",
      tag: WS_METHODS.queueRequeueMessage,
    }),
    queuedMessagesProjection: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:queue:projection",
      tag: WS_METHODS.subscribeQueuedMessages,
      transform: (stream) =>
        stream.pipe(Stream.mapAccum(Option.none<QueuedMessagesProjection>, projectQueuedMessages)),
    }),
  };
}
