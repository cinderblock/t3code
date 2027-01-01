/**
 * Durable send-later messages, outside the orchestration event log. Fired triggers replay the
 * stored send context as a normal `message.dispatch`. Rows are claimed `sending` before the turn
 * and settled after, so a failed settle write never replays as a second turn.
 */
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { CommandId, type EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  IDLE_COMPACTION_TEXT,
  threadBlockReleased,
  type ThreadBlockUntil,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import {
  QueuedMessageError,
  QueuedMessageSendContext,
  QueuedMessageStatus,
  QueuedMessageTrigger,
  type QueuedMessage,
  type QueuedMessageCancelInput,
  type QueuedMessageDiscardInput,
  type QueuedMessageEnqueueInput,
  type QueuedMessageId,
  type QueuedMessageListInput,
  type QueuedMessageListResult,
  type QueuedMessageRequeueInput,
  type QueuedMessageSendNowInput,
  type QueuedMessageStreamEvent,
  type QueuedMessageUpdateInput,
} from "@t3tools/contracts/queuedMessage";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts/settings";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  remapComposerContextAttachments,
} from "@t3tools/shared/composerContextReferences";
import { modelSelectionsEqual } from "@t3tools/shared/model";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import {
  IDLE_COMPACTION_RECORD_FIELDS,
  idleCompactionRecordFilter,
  resumedRun,
  shouldCompactBeforeSend,
} from "../orchestration-v2/IdleCompaction.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as LinkedThreadState from "../peer/LinkedThreadState.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as ResetTriggerPacer from "../scheduling/ResetTriggerPacer.ts";
import * as UsagePacePacer from "../scheduling/UsagePacePacer.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  batchTimedMessages,
  combineTimedMessages,
  labelLateMessage,
  type MessageBatch,
} from "./combineTimedMessages.ts";

const REACTOR_TICK = Duration.seconds(15);
const ARCHIVED_WHEN_DUE = "The thread was archived when this message came due";
/** Long enough to outlast a weekend away from a message an agent cancelled. */
const RESTORE_WINDOW = Duration.days(7);
/** A window that falls to this percent from above it has reset. */
const RESET_EPSILON_PERCENT = 5;
const QUEUED_RESET_PACER_SOURCE = "queued-messages";
const QUEUED_PACE_PACER_SOURCE = "queued-messages";

const TriggerJson = Schema.fromJsonString(QueuedMessageTrigger);
const SendContextJson = Schema.fromJsonString(QueuedMessageSendContext);
const AttachmentsJson = Schema.fromJsonString(Schema.Array(ChatAttachment));
const ContextJson = Schema.fromJsonString(OrchestrationMessageContext);
const decodeTriggerExit = Schema.decodeUnknownExit(TriggerJson);
const decodeSendContextExit = Schema.decodeUnknownExit(SendContextJson);
const decodeAttachmentsExit = Schema.decodeUnknownExit(AttachmentsJson);
const decodeContextExit = Schema.decodeUnknownExit(ContextJson);
const decodeStatusExit = Schema.decodeUnknownExit(QueuedMessageStatus);
const encodeTrigger = Schema.encodeSync(TriggerJson);
const encodeSendContext = Schema.encodeSync(SendContextJson);
const encodeAttachments = Schema.encodeSync(AttachmentsJson);
const encodeContext = Schema.encodeSync(ContextJson);

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

/**
 * The usage limits the reactor evaluates triggers against, keyed by provider
 * instance id (the trigger's `accountKey`).
 */
export type UsageLimitsByInstance = ReadonlyMap<string, ServerProviderUsageLimits>;

function usageLimitsByInstance(providers: ReadonlyArray<ServerProvider>): UsageLimitsByInstance {
  const limits = new Map<string, ServerProviderUsageLimits>();
  for (const provider of providers) {
    if (provider.usageLimits !== undefined && provider.usageLimits.windows.length > 0) {
      limits.set(provider.instanceId, provider.usageLimits);
    }
  }
  return limits;
}

const LEGACY_WINDOW_KINDS: Readonly<Record<string, ServerProviderUsageWindow["kind"]>> = {
  session: "session",
  weekly: "weekly",
  monthly: "monthly",
};

/**
 * Resolve a trigger's window. Exact provider ids win; the fork's earlier
 * `session:all` / `weekly:all` ids (and any other `<kind>:…` form) fall back
 * to the account-wide window of that kind — the one with the shortest id, since
 * model-scoped windows extend the base id (`seven_day` vs `seven_day_fable`).
 */
export function findTriggerWindow(
  limits: ServerProviderUsageLimits | undefined,
  windowId: string,
): ServerProviderUsageWindow | null {
  if (limits === undefined) return null;
  const exact = limits.windows.find((window) => window.id === windowId);
  if (exact !== undefined) return exact;
  const kind = LEGACY_WINDOW_KINDS[windowId.split(":")[0] ?? ""];
  if (kind === undefined) return null;
  return (
    limits.windows
      .filter((window) => window.kind === kind)
      .toSorted((a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id))[0] ?? null
  );
}

/**
 * The threads `thread` triggers wait on, by `awaitedThreadKey`, null once one is gone. A missing
 * key means not read, or a linked environment that hasn't answered.
 */
export type AwaitedThreads = ReadonlyMap<string, Parameters<typeof threadBlockReleased>[1]>;

const awaitedThreadKey = (trigger: Extract<QueuedMessageTrigger, { readonly type: "thread" }>) =>
  trigger.environmentId === undefined
    ? trigger.threadId
    : `${trigger.environmentId}\n${trigger.threadId}`;

/**
 * Pure trigger predicate, evaluated by the reactor each tick.
 *
 * Usage-based triggers tolerate missing data conservatively: no limits for
 * the instance means "not due" (never fire blind).
 */
export function isTriggerDue(
  trigger: QueuedMessageTrigger,
  nowMs: number,
  limitsByInstance: UsageLimitsByInstance,
  awaitedThreads: AwaitedThreads = new Map(),
): boolean {
  switch (trigger.type) {
    case "at": {
      const atMs = Date.parse(trigger.at);
      return Number.isFinite(atMs) && nowMs >= atMs;
    }
    case "window-reset": {
      const window = findTriggerWindow(limitsByInstance.get(trigger.accountKey), trigger.windowId);
      if (window === null) {
        return false;
      }
      // A row with no baseline outlived a build that fired at this line, so it was above it.
      const peakPercent = trigger.peakPercent ?? 100;
      if (peakPercent > RESET_EPSILON_PERCENT && window.usedPercent <= RESET_EPSILON_PERCENT) {
        return true;
      }
      const resetsAt = trigger.resetsAt === undefined ? window.resetsAt : trigger.resetsAt;
      const resetMs = resetsAt == null ? Number.NaN : Date.parse(resetsAt);
      return Number.isFinite(resetMs) && nowMs >= resetMs;
    }
    case "headroom": {
      const window = findTriggerWindow(limitsByInstance.get(trigger.accountKey), trigger.windowId);
      if (window === null || window.resetsAt === undefined) {
        return false;
      }
      const resetMs = Date.parse(window.resetsAt);
      if (!Number.isFinite(resetMs) || resetMs <= nowMs) {
        return false;
      }
      const remainingPercent = 100 - window.usedPercent;
      const minutesToReset = (resetMs - nowMs) / 60_000;
      return (
        remainingPercent >= trigger.minRemainingPercent && minutesToReset <= trigger.leadMinutes
      );
    }
    case "thread": {
      const thread = awaitedThreads.get(awaitedThreadKey(trigger));
      return (
        thread !== undefined &&
        threadBlockReleased(
          {
            until: trigger.until,
            blockedAt: trigger.since ?? DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
          },
          thread,
        )
      );
    }
    case "pace":
      return true;
  }
}

/**
 * Folds a read of the window into a stamped trigger, returning the same trigger when nothing
 * changed. A stored reset is kept: providers jitter it by a second on every read. An idle window
 * advertises none until its clock starts, so the first one ahead is the one to wait for.
 */
export function observeTriggerWindow(
  trigger: QueuedMessageTrigger,
  nowMs: number,
  limitsByInstance: UsageLimitsByInstance,
): QueuedMessageTrigger {
  if (trigger.type !== "window-reset" || trigger.peakPercent === undefined) return trigger;
  const window = findTriggerWindow(limitsByInstance.get(trigger.accountKey), trigger.windowId);
  if (window === null) return trigger;
  const upcoming =
    window.resetsAt !== undefined && Date.parse(window.resetsAt) > nowMs ? window.resetsAt : null;
  const resetsAt = trigger.resetsAt ?? upcoming;
  const peakPercent = Math.max(trigger.peakPercent, window.usedPercent);
  return resetsAt === trigger.resetsAt && peakPercent === trigger.peakPercent
    ? trigger
    : { ...trigger, resetsAt, peakPercent };
}

/** The baseline a new or re-chosen window trigger starts from. Never one a client supplied. */
export function stampTriggerBaseline(
  trigger: QueuedMessageTrigger,
  nowMs: number,
  limitsByInstance: UsageLimitsByInstance,
): QueuedMessageTrigger {
  if (trigger.type !== "window-reset") return trigger;
  const { type, accountKey, windowId } = trigger;
  return observeTriggerWindow(
    { type, accountKey, windowId, resetsAt: null, peakPercent: 0 },
    nowMs,
    limitsByInstance,
  );
}

/** When an agent's message sends. Windows are named by kind; the provider's ids vary. */
export type QueuedMessageWhen =
  | { readonly at: string }
  | { readonly windowReset: "session" | "weekly" }
  | {
      readonly afterThread: ThreadId;
      /** A linked environment's id when the thread lives there. */
      readonly afterEnvironmentId?: EnvironmentId | undefined;
      readonly until: ThreadBlockUntil;
    };

/**
 * Refuses what would send at once or never, since an agent cannot see the sidebar to notice.
 */
export function resolveScheduledTrigger(
  when: QueuedMessageWhen,
  accountKey: string,
  nowMs: number,
  limitsByInstance: UsageLimitsByInstance,
): { readonly trigger: QueuedMessageTrigger } | { readonly error: string } {
  if ("afterThread" in when) {
    return {
      trigger: {
        type: "thread",
        threadId: when.afterThread,
        ...(when.afterEnvironmentId === undefined
          ? {}
          : { environmentId: when.afterEnvironmentId }),
        until: when.until,
      },
    };
  }
  if ("at" in when) {
    return Date.parse(when.at) > nowMs
      ? { trigger: { type: "at", at: when.at } }
      : { error: `${when.at} is not in the future` };
  }
  const window = findTriggerWindow(limitsByInstance.get(accountKey), `${when.windowReset}:all`);
  if (window === null) {
    return { error: `This thread's provider reports no ${when.windowReset} usage window` };
  }
  return { trigger: { type: "window-reset", accountKey, windowId: window.id } };
}

interface QueuedMessageRow {
  readonly id: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly text: string;
  readonly attachmentsJson: string | null;
  readonly contextJson: string | null;
  readonly triggerJson: string;
  readonly sendContextJson: string;
  readonly status: string;
  readonly origin: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sentAt: string | null;
  readonly failureDetail: string | null;
  readonly restorableUntil: string | null;
  readonly cancelledBy: string | null;
  readonly paceHeldSince: string | null;
  /** The combined turn's message, when this row last went out as part of one. */
  readonly sentMessageId: string | null;
}

/**
 * Decode one row, or explain why it cannot be. A row an older build wrote in a
 * shape this one no longer accepts must not take the whole queue down with it:
 * `list` leaves it out and the reactor retires it as failed.
 */
export function decodeQueuedMessageRow(
  row: QueuedMessageRow,
): { readonly message: QueuedMessage } | { readonly error: string } {
  const trigger = decodeTriggerExit(row.triggerJson);
  if (Exit.isFailure(trigger)) return { error: "Stored trigger could not be read" };
  const sendContext = decodeSendContextExit(row.sendContextJson);
  if (Exit.isFailure(sendContext)) return { error: "Stored send settings could not be read" };
  const status = decodeStatusExit(row.status);
  if (Exit.isFailure(status)) return { error: `Unknown status "${row.status}"` };
  const attachments =
    row.attachmentsJson === null ? null : decodeAttachmentsExit(row.attachmentsJson);
  if (attachments !== null && Exit.isFailure(attachments)) {
    return { error: "Stored attachments could not be read" };
  }
  const context = row.contextJson === null ? null : decodeContextExit(row.contextJson);
  if (context !== null && Exit.isFailure(context)) {
    return { error: "Stored context could not be read" };
  }
  return {
    message: {
      id: row.id as QueuedMessageId,
      threadId: ThreadId.make(row.threadId),
      messageId: MessageId.make(row.messageId),
      text: row.text,
      ...(attachments === null ? {} : { attachments: attachments.value }),
      ...(context === null ? {} : { context: context.value }),
      trigger: trigger.value,
      sendContext: sendContext.value,
      status: status.value,
      origin: row.origin as QueuedMessage["origin"],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      sentAt: row.sentAt,
      failureDetail: row.failureDetail,
      ...(row.paceHeldSince === null ? {} : { paceHeldSince: row.paceHeldSince }),
      ...(row.restorableUntil === null ? {} : { restorableUntil: row.restorableUntil }),
      ...(row.cancelledBy === null
        ? {}
        : { cancelledBy: row.cancelledBy as NonNullable<QueuedMessage["cancelledBy"]> }),
    },
  };
}

export class QueuedMessageService extends Context.Service<
  QueuedMessageService,
  {
    readonly enqueue: (
      input: QueuedMessageEnqueueInput,
    ) => Effect.Effect<QueuedMessage, QueuedMessageError>;
    /** Queues a message an agent wrote. It sends as the agent, in the thread's modes and model. */
    readonly enqueueForThread: (input: {
      readonly id: QueuedMessageId;
      readonly thread: Pick<
        OrchestrationV2ThreadShell,
        "id" | "providerInstanceId" | "runtimeMode" | "interactionMode" | "linkOrigin"
      >;
      readonly text: string;
      readonly when: QueuedMessageWhen;
    }) => Effect.Effect<QueuedMessage, QueuedMessageError>;
    readonly update: (
      input: QueuedMessageUpdateInput,
    ) => Effect.Effect<QueuedMessage, QueuedMessageError>;
    /**
     * Changes only the model a pending or failed message sends with. False when it is no longer
     * waiting, or no longer on `expected`.
     */
    readonly setModelSelection: (input: {
      readonly id: QueuedMessageId;
      readonly expected: ModelSelection;
      readonly modelSelection: ModelSelection;
    }) => Effect.Effect<boolean, QueuedMessageError>;
    /**
     * Cancels a pending or failed message, keeping its content for `RESTORE_WINDOW` so that losing
     * this response can't lose the message. Fails when the message is past that, so a success
     * proves this caller took it back and nobody else did.
     */
    readonly cancel: (
      input: QueuedMessageCancelInput,
    ) => Effect.Effect<QueuedMessage, QueuedMessageError>;
    /**
     * An agent's `cancel`, refusing a message that belongs to another thread. The user's message
     * stays restorable and says who cancelled it; an agent's own has nothing worth keeping.
     */
    readonly cancelForThread: (input: {
      readonly id: QueuedMessageId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<QueuedMessage, QueuedMessageError>;
    /**
     * Drops the content of a failed or restorable message: the second half of a take-back, or a
     * dismiss. Repeating it succeeds, since the caller wants the same end state either way.
     */
    readonly discard: (
      input: QueuedMessageDiscardInput,
    ) => Effect.Effect<QueuedMessage, QueuedMessageError>;
    /** Dispatches a pending or failed queued message immediately, bypassing its trigger and usage pace. */
    readonly sendNow: (
      input: QueuedMessageSendNowInput,
    ) => Effect.Effect<QueuedMessage, QueuedMessageError>;
    /** Returns a failed queued message to pending so it waits on its trigger and usage pace again. */
    readonly requeue: (
      input: QueuedMessageRequeueInput,
    ) => Effect.Effect<QueuedMessage, QueuedMessageError>;
    /**
     * Takes back everything not yet sent on a thread that is gone, files included. A failed row
     * goes too: its files are the thread's or nobody's, and either way nothing else removes them.
     */
    readonly cancelForDeletedThread: (
      threadId: ThreadId,
    ) => Effect.Effect<void, QueuedMessageError>;
    readonly list: (
      input: QueuedMessageListInput,
    ) => Effect.Effect<QueuedMessageListResult, QueuedMessageError>;
    readonly streamMessages: (
      input: QueuedMessageListInput,
    ) => Stream.Stream<QueuedMessageStreamEvent, QueuedMessageError>;
  }
>()("t3/queue/QueuedMessageService") {}

const toQueuedError = (message: string) => (cause: unknown) =>
  new QueuedMessageError({ message, cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const linked = yield* LinkedThreadState.LinkedThreadState;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const providerRegistry = yield* ProviderRegistry;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const resetPacer = yield* ResetTriggerPacer.ResetTriggerPacer;
  const pacePacer = yield* UsagePacePacer.UsagePacePacer;
  const attachmentServices = yield* Effect.context<
    FileSystem.FileSystem | ServerConfig.ServerConfig | DocumentText.DocumentText
  >();
  // Remembers window-reset rows whose reset already fired while they waited on the pacer.
  const triggeredResetIds = new Set<string>();

  const withBaseline = Effect.fn("QueuedMessageService.withBaseline")(function* (
    trigger: QueuedMessageTrigger,
  ) {
    if (trigger.type === "thread") return { ...trigger, since: yield* nowIso };
    if (trigger.type !== "window-reset") return trigger;
    return stampTriggerBaseline(
      trigger,
      yield* Clock.currentTimeMillis,
      usageLimitsByInstance(yield* providerRegistry.getProviders),
    );
  });

  const eventsPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<QueuedMessageStreamEvent>(),
    (pubsub) => PubSub.shutdown(pubsub),
  );
  const serviceScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
    Scope.close(scope, Exit.void),
  );

  const rowColumns = sql`
        id,
        thread_id AS "threadId",
        message_id AS "messageId",
        text,
        attachments_json AS "attachmentsJson",
        context_json AS "contextJson",
        trigger_json AS "triggerJson",
        send_context_json AS "sendContextJson",
        status,
        origin,
        created_at AS "createdAt",
        updated_at AS "updatedAt",
        sent_at AS "sentAt",
        failure_detail AS "failureDetail",
        restorable_until AS "restorableUntil",
        cancelled_by AS "cancelledBy",
        pace_held_since AS "paceHeldSince",
        sent_message_id AS "sentMessageId"
  `;
  const isRestorable = sql`(status = 'cancelled' AND restorable_until IS NOT NULL)`;

  const selectRows = (threadId: string | undefined, status: string | undefined) =>
    sql`
      SELECT ${rowColumns}
      FROM fork_queued_messages
      WHERE 1 = 1
        ${threadId === undefined ? sql`` : sql`AND thread_id = ${threadId}`}
        ${status === undefined ? sql`` : sql`AND status = ${status}`}
      ORDER BY created_at ASC
    `.pipe(
      Effect.map((rows) => rows as unknown as ReadonlyArray<QueuedMessageRow>),
      Effect.mapError(toQueuedError("Failed to load queued messages")),
    );

  const loadRow = Effect.fn("QueuedMessageService.loadRow")(function* (id: string) {
    const rows = yield* sql`
      SELECT ${rowColumns}
      FROM fork_queued_messages
      WHERE id = ${id}
    `.pipe(Effect.mapError(toQueuedError("Failed to load queued message")));
    if (rows.length === 0) {
      return yield* new QueuedMessageError({ message: `Queued message ${id} was not found` });
    }
    return rows[0] as unknown as QueuedMessageRow;
  });

  const loadById = Effect.fn("QueuedMessageService.loadById")(function* (id: string) {
    const decoded = decodeQueuedMessageRow(yield* loadRow(id));
    if ("error" in decoded) {
      return yield* new QueuedMessageError({ message: `Queued message ${id}: ${decoded.error}` });
    }
    return decoded.message;
  });

  /** Matches rows nobody has edited since they were read. */
  const asRead = (messages: ReadonlyArray<QueuedMessage>) =>
    sql.or(messages.map(({ id, updatedAt }) => sql`(id = ${id} AND updated_at = ${updatedAt})`));

  const publishUpsert = (message: QueuedMessage) =>
    PubSub.publish(eventsPubSub, { _tag: "upserted", message }).pipe(Effect.asVoid);

  const releaseAttachments = (attachments: ReadonlyArray<ChatAttachment>) =>
    AttachmentClaims.releaseClaimedAttachments(
      attachments.flatMap((attachment) => {
        const path = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
        return path === null ? [] : [path];
      }),
    ).pipe(Effect.provide(attachmentServices));

  /** A message queued behind a first message may turn out to be the first one. */
  const pendingLaunchFor = Effect.fn("QueuedMessageService.pendingLaunchFor")(function* (
    threadId: ThreadId,
  ) {
    for (const row of yield* selectRows(threadId, "pending")) {
      const decoded = decodeQueuedMessageRow(row);
      if ("message" in decoded && decoded.message.sendContext.launch !== undefined) {
        return decoded.message.sendContext.launch;
      }
    }
    return undefined;
  });

  /** The thread exists from here on, so the Scheduled section and the queue need nothing special. */
  const createLaunchThread = Effect.fn("QueuedMessageService.createLaunchThread")(function* (
    input: QueuedMessageEnqueueInput,
    launch: NonNullable<QueuedMessageSendContext["launch"]>,
  ) {
    const { modelSelection, runtimeMode, interactionMode } = input.sendContext;
    if (modelSelection === undefined) {
      return yield* new QueuedMessageError({ message: "A first message needs a model" });
    }
    const refused = (cause: { readonly message: string }) =>
      new QueuedMessageError({ message: cause.message, cause });
    yield* launches
      .checkWorktreeBase({
        projectId: launch.projectId,
        workspaceStrategy: launch.workspaceStrategy,
      })
      .pipe(Effect.mapError(refused));
    const existing = yield* threads.getThreadShell(input.threadId).pipe(Effect.mapError(refused));
    if (existing !== null) return false;
    const { workspaceStrategy } = launch;
    yield* threads
      .dispatch({
        type: "thread.create",
        commandId: CommandId.make(`server:queued-message:${input.id}:thread`),
        threadId: input.threadId,
        projectId: launch.projectId,
        title: launch.title,
        modelSelection,
        runtimeMode,
        interactionMode,
        // The base stands in for the branch until the launch makes the worktree.
        branch:
          workspaceStrategy.branch ??
          (workspaceStrategy.type === "worktree" ? workspaceStrategy.baseRef : null),
        worktreePath:
          workspaceStrategy.type === "existing_worktree" ? workspaceStrategy.worktreePath : null,
        createdBy: "user",
        creationSource: "web",
        ...(launch.priority === undefined ? {} : { priority: launch.priority }),
        ...(launch.tags === undefined ? {} : { tags: launch.tags }),
      })
      .pipe(Effect.mapError(refused));
    return true;
  });

  const enqueue: QueuedMessageService["Service"]["enqueue"] = Effect.fn(
    "QueuedMessageService.enqueue",
  )(function* (input) {
    const launch = input.sendContext.launch ?? (yield* pendingLaunchFor(input.threadId));
    const sendContext = launch === undefined ? input.sendContext : { ...input.sendContext, launch };
    const uploads = input.attachments ?? [];
    // `cancel` deletes these files, so a row may only hold copies made for it.
    if (!uploads.every(AttachmentClaims.attachmentIsPendingUpload)) {
      return yield* new QueuedMessageError({ message: "Attachments must be pending uploads" });
    }
    // A pending upload is swept after a day; a message can wait a week for its window.
    const claimed = yield* AttachmentClaims.claimPendingAttachments({
      threadId: input.threadId,
      attachments: uploads,
    }).pipe(
      Effect.provide(attachmentServices),
      Effect.mapError((cause) => new QueuedMessageError({ message: cause.message, cause })),
    );
    const releaseClaims = AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths).pipe(
      Effect.provide(attachmentServices),
    );
    const context = remapComposerContextAttachments(input.context, uploads, claimed.attachments);
    const createdThread =
      input.sendContext.launch === undefined
        ? false
        : yield* createLaunchThread(input, input.sendContext.launch).pipe(
            Effect.tapError(() => releaseClaims),
          );
    const trigger = yield* withBaseline(input.trigger);
    const now = yield* nowIso;
    yield* sql`
      INSERT INTO fork_queued_messages (
        id, thread_id, message_id, text, attachments_json, context_json, trigger_json,
        send_context_json, status, origin, created_at, updated_at, sent_at, failure_detail
      ) VALUES (
        ${input.id}, ${input.threadId}, ${input.messageId}, ${input.text},
        ${claimed.attachments.length === 0 ? null : encodeAttachments(claimed.attachments)},
        ${context === undefined ? null : encodeContext(context)},
        ${encodeTrigger(trigger)}, ${encodeSendContext(sendContext)},
        ${"pending"}, ${input.origin}, ${now}, ${now}, ${null}, ${null}
      )
    `.pipe(
      Effect.mapError(toQueuedError("Failed to enqueue message")),
      Effect.tapError(() =>
        Effect.andThen(
          releaseClaims,
          createdThread
            ? threads
                .dispatch({
                  type: "thread.delete",
                  commandId: CommandId.make(`server:queued-message:${input.id}:thread-delete`),
                  threadId: input.threadId,
                })
                .pipe(Effect.ignore)
            : Effect.void,
        ),
      ),
    );
    const message = yield* loadById(input.id);
    yield* publishUpsert(message);
    return message;
  });

  const enqueueForThread: QueuedMessageService["Service"]["enqueueForThread"] = Effect.fn(
    "QueuedMessageService.enqueueForThread",
  )(function* ({ id, thread, text, when }) {
    const resolved = resolveScheduledTrigger(
      when,
      thread.providerInstanceId,
      yield* Clock.currentTimeMillis,
      usageLimitsByInstance(yield* providerRegistry.getProviders),
    );
    if ("error" in resolved) {
      return yield* new QueuedMessageError({ message: resolved.error });
    }
    if (resolved.trigger.type === "thread" && resolved.trigger.environmentId !== undefined) {
      yield* linked
        .checkNewWait({
          waiter: thread,
          environmentId: resolved.trigger.environmentId,
          threadId: resolved.trigger.threadId,
          until: resolved.trigger.until,
          now: yield* DateTime.now,
        })
        .pipe(Effect.mapError((error) => new QueuedMessageError({ message: error.message })));
    } else if (resolved.trigger.type === "thread") {
      if (resolved.trigger.threadId === thread.id) {
        return yield* new QueuedMessageError({ message: "A thread can't wait on itself." });
      }
      const awaited = yield* threads
        .getThreadShell(resolved.trigger.threadId)
        .pipe(Effect.mapError(toQueuedError("Failed to read the awaited thread")));
      const nothingToWaitFor =
        awaited === null ||
        threadBlockReleased({ until: resolved.trigger.until, blockedAt: yield* nowIso }, awaited);
      if (nothingToWaitFor) {
        return yield* new QueuedMessageError({
          message: `Thread ${resolved.trigger.threadId} is already ${resolved.trigger.until}; there is nothing to wait for.`,
        });
      }
    }
    return yield* enqueue({
      id,
      threadId: thread.id,
      messageId: MessageId.make(`send-later:${id}`),
      text,
      trigger: resolved.trigger,
      sendContext: { runtimeMode: thread.runtimeMode, interactionMode: thread.interactionMode },
      origin: "agent",
    });
  });

  const update: QueuedMessageService["Service"]["update"] = Effect.fn(
    "QueuedMessageService.update",
  )(function* (input) {
    const existing = yield* loadById(input.id);
    if (existing.status !== "pending") {
      return yield* new QueuedMessageError({
        message: `Queued message ${input.id} is ${existing.status}; only pending messages can be edited`,
      });
    }
    const now = yield* nowIso;
    const nextTrigger =
      input.trigger === undefined ? existing.trigger : yield* withBaseline(input.trigger);
    const nextText = input.text ?? existing.text;
    const updated = yield* sql`
      UPDATE fork_queued_messages
      SET trigger_json = ${encodeTrigger(nextTrigger)}, text = ${nextText}, updated_at = ${now}
        ${input.trigger === undefined ? sql`` : sql`, pace_held_since = NULL`}
      WHERE id = ${input.id} AND status = 'pending'
      RETURNING id
    `.pipe(Effect.mapError(toQueuedError("Failed to update queued message")));
    if (updated.length === 0) {
      return yield* new QueuedMessageError({
        message: `Queued message ${input.id} is no longer pending, so the edit was not saved`,
      });
    }
    if (input.trigger !== undefined) {
      triggeredResetIds.delete(input.id);
      if (triggeredResetIds.size === 0) {
        yield* resetPacer.setWaitingPriority(QUEUED_RESET_PACER_SOURCE, null);
      }
    }
    const message = yield* loadById(input.id);
    yield* publishUpsert(message);
    return message;
  });

  const setModelSelection: QueuedMessageService["Service"]["setModelSelection"] = Effect.fn(
    "QueuedMessageService.setModelSelection",
  )(function* ({ id, expected, modelSelection }) {
    const row = yield* loadRow(id);
    const decoded = decodeQueuedMessageRow(row);
    if (!("message" in decoded)) return false;
    const { sendContext } = decoded.message;
    if (
      sendContext.modelSelection === undefined ||
      !modelSelectionsEqual(sendContext.modelSelection, expected)
    ) {
      return false;
    }
    // Matching what was read keeps an edit or a send that landed in between.
    const updated = yield* sql`
      UPDATE fork_queued_messages
      SET send_context_json = ${encodeSendContext({ ...sendContext, modelSelection })},
          updated_at = ${yield* nowIso}
      WHERE id = ${id} AND status IN ('pending', 'failed')
        AND send_context_json = ${row.sendContextJson}
      RETURNING id
    `.pipe(Effect.mapError(toQueuedError("Failed to change the queued message's model")));
    if (updated.length === 0) return false;
    yield* publishUpsert(yield* loadById(id));
    return true;
  });

  const cancelAs = Effect.fn("QueuedMessageService.cancelAs")(function* (
    id: QueuedMessageId,
    cancelledBy: NonNullable<QueuedMessage["cancelledBy"]>,
  ) {
    const refused = (status: QueuedMessage["status"]) =>
      new QueuedMessageError({
        message: `Queued message ${id} is ${status}; only pending or failed messages can be cancelled`,
      });
    const existing = yield* loadById(id);
    if (existing.status !== "pending" && existing.status !== "failed") {
      return yield* refused(existing.status);
    }
    const now = yield* DateTime.now;
    const restorableUntil = DateTime.formatIso(DateTime.addDuration(now, RESTORE_WINDOW));
    const updated = yield* sql`
      UPDATE fork_queued_messages
      SET status = 'cancelled', updated_at = ${DateTime.formatIso(now)},
        restorable_until = ${restorableUntil}, cancelled_by = ${cancelledBy}
      WHERE id = ${id} AND status = ${existing.status}
      RETURNING id
    `.pipe(Effect.mapError(toQueuedError("Failed to cancel queued message")));
    if (updated.length === 0) {
      return yield* refused((yield* loadById(id)).status);
    }
    triggeredResetIds.delete(id);
    if (triggeredResetIds.size === 0) {
      yield* resetPacer.setWaitingPriority(QUEUED_RESET_PACER_SOURCE, null);
    }
    const message = yield* loadById(id);
    yield* publishUpsert(message);
    return message;
  });

  const cancel: QueuedMessageService["Service"]["cancel"] = Effect.fn(
    "QueuedMessageService.cancel",
  )(function* ({ id }) {
    return yield* cancelAs(id, "user");
  });

  /** Whether the row's last send is in its thread, whatever became of the row afterwards. */
  const reachedThread = Effect.fn("QueuedMessageService.reachedThread")(
    function* (row: QueuedMessageRow) {
      const threadId = ThreadId.make(row.threadId);
      if ((yield* threads.getThreadShell(threadId)) === null) return false;
      const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
        messageIds: [MessageId.make(row.sentMessageId ?? row.messageId)],
      });
      return messages.length > 0;
    },
    Effect.mapError(toQueuedError("Failed to read a queued message's thread")),
  );

  /** A send that failed may still have gone out, and then the thread uses these same files. */
  const threadHoldsFiles = Effect.fn("QueuedMessageService.threadHoldsFiles")(function* (
    row: QueuedMessageRow,
    message: QueuedMessage,
  ) {
    if (message.failureDetail === null || (message.attachments ?? []).length === 0) return false;
    return yield* reachedThread(row);
  });

  /** A row this build can't read has no client showing it and nothing it could safely remove. */
  const discardRow = Effect.fn("QueuedMessageService.discardRow")(function* (
    row: QueuedMessageRow,
  ) {
    const decoded = decodeQueuedMessageRow(row);
    const message = "message" in decoded ? decoded.message : null;
    const keepFiles = message !== null && (yield* threadHoldsFiles(row, message));
    const now = yield* nowIso;
    const discarded = yield* sql`
      UPDATE fork_queued_messages
      SET status = 'cancelled', updated_at = ${now}, attachments_json = NULL, context_json = NULL,
        restorable_until = NULL
      WHERE id = ${row.id} AND (status = 'failed' OR ${isRestorable})
      RETURNING id
    `.pipe(Effect.mapError(toQueuedError("Failed to discard queued message")));
    if (discarded.length === 0 || message === null) return;
    if (!keepFiles) {
      yield* releaseAttachments(message.attachments ?? []);
    }
    yield* loadById(row.id).pipe(Effect.flatMap(publishUpsert));
  });

  const discard: QueuedMessageService["Service"]["discard"] = Effect.fn(
    "QueuedMessageService.discard",
  )(function* ({ id }) {
    const row = yield* loadRow(id);
    if (row.status === "pending" || row.status === "sending" || row.status === "sent") {
      return yield* new QueuedMessageError({
        message: `Queued message ${id} is ${row.status}; only failed or cancelled messages can be discarded`,
      });
    }
    yield* discardRow(row);
    return yield* loadById(id);
  });

  const sendNow: QueuedMessageService["Service"]["sendNow"] = Effect.fn(
    "QueuedMessageService.sendNow",
  )(function* ({ id }) {
    const existing = yield* loadById(id);
    if (existing.status !== "pending" && existing.status !== "failed") {
      return yield* new QueuedMessageError({
        message: `Queued message ${id} is ${existing.status}; only pending or failed messages can be sent now`,
      });
    }
    const [claimed] = yield* claim([existing], { override: true });
    if (claimed === undefined) {
      return yield* new QueuedMessageError({
        message: `Queued message ${id} is no longer ${existing.status}`,
      });
    }
    triggeredResetIds.delete(id);
    if (triggeredResetIds.size === 0) {
      yield* resetPacer.setWaitingPriority(QUEUED_RESET_PACER_SOURCE, null);
    }
    const sent = yield* dispatchMessage(claimed, [claimed]);
    if (sent) {
      const instanceId =
        claimed.sendContext.modelSelection?.instanceId ??
        (yield* threads.getThreadShell(claimed.threadId).pipe(
          Effect.map((shell) => shell?.providerInstanceId),
          Effect.catchCause(() => Effect.undefined),
        ));
      yield* pacePacer.recordStart(instanceId);
    }
    return yield* loadById(id);
  });

  const requeue: QueuedMessageService["Service"]["requeue"] = Effect.fn(
    "QueuedMessageService.requeue",
  )(function* ({ id }) {
    const existing = yield* loadById(id);
    if (existing.status !== "failed") {
      return yield* new QueuedMessageError({
        message: `Queued message ${id} is ${existing.status}; only failed messages can be requeued`,
      });
    }
    const now = yield* nowIso;
    const nextTrigger = yield* withBaseline(existing.trigger);
    const updated = yield* sql`
      UPDATE fork_queued_messages
      SET status = 'pending', failure_detail = NULL, trigger_json = ${encodeTrigger(nextTrigger)},
        pace_held_since = NULL, updated_at = ${now}
      WHERE id = ${id} AND status = 'failed'
      RETURNING id
    `.pipe(Effect.mapError(toQueuedError("Failed to requeue message")));
    if (updated.length === 0) {
      return yield* new QueuedMessageError({
        message: `Queued message ${id} is no longer failed`,
      });
    }
    triggeredResetIds.delete(id);
    const message = yield* loadById(id);
    yield* publishUpsert(message);
    return message;
  });

  const cancelForThread: QueuedMessageService["Service"]["cancelForThread"] = Effect.fn(
    "QueuedMessageService.cancelForThread",
  )(function* ({ id, threadId }) {
    const message = yield* loadById(id);
    if (message.threadId !== threadId) {
      return yield* new QueuedMessageError({ message: `Queued message ${id} was not found` });
    }
    const cancelled = yield* cancelAs(id, "agent");
    return message.origin === "agent" ? yield* discard({ id }) : cancelled;
  });

  const cancelForDeletedThread: QueuedMessageService["Service"]["cancelForDeletedThread"] =
    Effect.fn("QueuedMessageService.cancelForDeletedThread")(function* (threadId) {
      const rows = yield* selectRows(threadId, undefined);
      const now = yield* nowIso;
      // `sending` too: a send racing the delete has nothing left to settle, so it can't undo this.
      const cancelled = yield* sql<{ readonly id: string }>`
        UPDATE fork_queued_messages
        SET status = 'cancelled', updated_at = ${now}, attachments_json = NULL, context_json = NULL,
          restorable_until = NULL
        WHERE thread_id = ${threadId} AND (status IN ('pending', 'sending', 'failed') OR ${isRestorable})
        RETURNING id
      `.pipe(Effect.mapError(toQueuedError("Failed to cancel a deleted thread's messages")));
      const cancelledIds = new Set(cancelled.map((row) => row.id));
      for (const row of rows.filter((candidate) => cancelledIds.has(candidate.id))) {
        const attachments =
          row.attachmentsJson === null ? null : decodeAttachmentsExit(row.attachmentsJson);
        if (attachments !== null && Exit.isSuccess(attachments)) {
          yield* releaseAttachments(attachments.value);
        }
        // A row this build can't read has no client showing it.
        yield* loadById(row.id).pipe(Effect.flatMap(publishUpsert), Effect.ignore);
      }
    });

  const list: QueuedMessageService["Service"]["list"] = Effect.fn("QueuedMessageService.list")(
    function* (input) {
      const rows = yield* selectRows(input.threadId, undefined);
      const messages: Array<QueuedMessage> = [];
      for (const row of rows) {
        const decoded = decodeQueuedMessageRow(row);
        if ("message" in decoded) messages.push(decoded.message);
      }
      return { messages };
    },
  );

  const streamMessages: QueuedMessageService["Service"]["streamMessages"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(eventsPubSub);
        const initial = yield* list(input);
        return Stream.concat(
          Stream.make({ _tag: "snapshot" as const, messages: initial.messages }),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter(
              (event) =>
                input.threadId === undefined ||
                event._tag === "removed" ||
                (event._tag === "upserted" && event.message.threadId === input.threadId) ||
                event._tag === "snapshot",
            ),
          ),
        );
      }),
    );

  /**
   * Take ownership of pending rows that go out as one turn, and return those it got. Only a
   * matching row flips, so a message can be dispatched at most once per claim no matter how the
   * settle goes. A row cancelled or edited since it was read stays behind, and an edited one is
   * read again next tick. `override` is a person's Send now, which also takes a failed row.
   */
  const claim = Effect.fn("QueuedMessageService.claim")(function* (
    messages: MessageBatch,
    options?: { readonly override?: boolean },
  ) {
    const now = yield* nowIso;
    const ids = messages.map((message) => message.id);
    // Fresh per attempt: retrying these one by one must not repeat a combined turn's id.
    const sentMessageId =
      messages.length === 1 ? null : MessageId.make(`queued-batch:${messages[0].id}:${now}`);
    const claimable =
      options?.override === true
        ? sql`status IN ('pending', 'failed') AND ${sql.in("id", ids)}`
        : sql`status = 'pending' AND ${asRead(messages)}`;
    const rows = yield* sql<{ readonly id: string }>`
      UPDATE fork_queued_messages
      SET status = 'sending', failure_detail = NULL, updated_at = ${now},
        sent_message_id = ${sentMessageId}
      WHERE ${claimable}
      RETURNING id
    `.pipe(Effect.mapError(toQueuedError("Failed to claim queued message")));
    const claimedIds = new Set(rows.map((row) => row.id));
    const claimed: Array<QueuedMessage> = [];
    for (const id of ids.filter((candidate) => claimedIds.has(candidate))) {
      const message = yield* loadById(id);
      if (message.status !== "sending") continue;
      claimed.push(sentMessageId === null ? message : { ...message, messageId: sentMessageId });
    }
    return claimed;
  });

  const markSent = Effect.fn("QueuedMessageService.markSent")(function* (
    ids: ReadonlyArray<string>,
  ) {
    const now = yield* nowIso;
    yield* sql`
      UPDATE fork_queued_messages
      SET status = 'sent', sent_at = ${now}, updated_at = ${now},
        attachments_json = NULL, context_json = NULL
      WHERE ${sql.in("id", ids)} AND status = 'sending'
    `.pipe(Effect.mapError(toQueuedError("Failed to mark queued message sent")));
    for (const id of ids) {
      yield* loadById(id).pipe(Effect.flatMap(publishUpsert));
    }
  });

  /** Written once per hold, not per tick, so a long hold costs neither writes nor stream events. */
  const setPaceHeld = Effect.fn("QueuedMessageService.setPaceHeld")(function* (
    messages: MessageBatch,
    held: boolean,
  ) {
    if (messages.every((message) => (message.paceHeldSince !== undefined) === held)) return;
    const changed = yield* sql<{ readonly id: string }>`
      UPDATE fork_queued_messages
      SET pace_held_since = ${held ? yield* nowIso : null}
      WHERE status = 'pending' AND ${asRead(messages)}
        AND pace_held_since ${held ? sql`IS NULL` : sql`IS NOT NULL`}
      RETURNING id
    `.pipe(Effect.mapError(toQueuedError("Failed to save a queued message's hold")));
    for (const { id } of changed) {
      yield* loadById(id).pipe(Effect.flatMap(publishUpsert));
    }
  });

  const markFailed = Effect.fn("QueuedMessageService.markFailed")(function* (
    id: string,
    detail: string,
  ) {
    const now = yield* nowIso;
    yield* sql`
      UPDATE fork_queued_messages
      SET status = 'failed', failure_detail = ${detail}, updated_at = ${now}
      WHERE id = ${id} AND status IN ('pending', 'sending')
    `.pipe(Effect.mapError(toQueuedError("Failed to mark queued message failed")));
    const message = yield* loadById(id);
    yield* publishUpsert(message);
  });

  /** Staleness is read here, not at queue time: the wait is what makes a session go cold. */
  const compactsFirst = Effect.fn("QueuedMessageService.compactsFirst")(
    function* (message: QueuedMessage) {
      if (message.sendContext.keepFullHistory === true) return false;
      const { runs, thread } = yield* threads.getThreadRecords(message.threadId, ["runs"]);
      const run = resumedRun(runs);
      const instanceId = thread.providerInstanceId;
      const current = yield* settings.getSettings;
      if (
        run === null ||
        // Compacting a session this message is leaving for another provider helps nobody.
        (message.sendContext.modelSelection?.instanceId ?? instanceId) !== instanceId ||
        resolveIdleCompaction(current, instanceId) === "off" ||
        !resolveProjectProviderInstanceEnabled(current, thread.projectId, instanceId)
      ) {
        return false;
      }
      const records = yield* threads.getThreadRecords(
        message.threadId,
        IDLE_COMPACTION_RECORD_FIELDS,
        idleCompactionRecordFilter(run.id),
      );
      return shouldCompactBeforeSend(records, yield* nowIso);
    },
    (effect, message) => {
      // A stale session costs tokens; losing the send would cost the message.
      const sendAnyway = (cause: unknown) =>
        Effect.logWarning("queued message sent without idle compaction", {
          threadId: message.threadId,
          cause,
        }).pipe(Effect.as(false));
      return effect.pipe(Effect.catch(sendAnyway), Effect.catchDefect(sendAnyway));
    },
  );

  /** Null once the thread has started, whoever started it; the message is then a follow-up. */
  const unstartedThread = Effect.fn("QueuedMessageService.unstartedThread")(function* (
    threadId: ThreadId,
  ) {
    const { thread, runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
    const messageCount = yield* threads.getMessageCount(threadId);
    return runs.length === 0 && messageCount === 0 ? thread : null;
  });

  const sendMessage = Effect.fn("QueuedMessageService.sendMessage")(function* (
    message: QueuedMessage,
  ) {
    // `claim` stamps `updatedAt`, so an explicit retry after failure gets a fresh command id.
    const commandId = CommandId.make(`server:queued-message:${message.id}:${message.updatedAt}`);
    const attachments = message.attachments ?? [];
    const text =
      message.text.length === 0 && attachments.length > 0
        ? ATTACHMENT_ONLY_BOOTSTRAP_PROMPT
        : message.text;
    const createdBy = message.origin === "agent" ? "agent" : "user";
    const { launch, modelSelection } = message.sendContext;
    const thread = launch === undefined ? null : yield* unstartedThread(message.threadId);
    if (launch !== undefined && thread !== null) {
      return yield* launches.launch({
        commandId,
        threadId: message.threadId,
        reuseExistingThread: true,
        projectId: launch.projectId,
        title: thread.title,
        generateTitle: thread.title === launch.title,
        modelSelection: modelSelection ?? thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        workspaceStrategy: launch.workspaceStrategy,
        initialMessage: {
          messageId: message.messageId,
          text,
          attachments,
          ...(message.context !== undefined ? { context: message.context } : {}),
        },
        createdBy,
        creationSource: "server",
      });
    }
    // As in the composer: the message below queues behind this run, so a compaction that fails
    // holds it in the thread rather than losing it, and a refused one fails this row.
    if (yield* compactsFirst(message)) {
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${commandId}:compact`),
        threadId: message.threadId,
        messageId: MessageId.make(`queued-compact:${message.id}`),
        text: IDLE_COMPACTION_TEXT,
        attachments: [],
        ...(modelSelection !== undefined ? { modelSelection } : {}),
        dispatchMode: { type: "queue_after_active" },
        idleCompaction: "onReturn",
        createdBy: "agent",
        creationSource: "server",
      });
    }
    // Runtime and interaction mode are thread state in orchestration v2, so the
    // send follows the thread's current modes; only the model rides along.
    // `queue_after_active` starts the run when the thread is idle and lines it
    // up behind a run that is still going when the trigger fires.
    return yield* threads.dispatch({
      type: "message.dispatch",
      commandId,
      threadId: message.threadId,
      messageId: message.messageId,
      text,
      ...(message.context !== undefined ? { context: message.context } : {}),
      attachments,
      ...(modelSelection !== undefined ? { modelSelection } : {}),
      dispatchMode: { type: "queue_after_active" },
      // Delivery already passed this service's pace slot (or Send now overrode it); a pace-held
      // run queue must not hold it again and strand the slot through its cooldown.
      bypassUsagePace: true,
      createdBy,
      creationSource: "server",
    });
  });

  /** Sends `message` and settles every row it carries. */
  const dispatchMessage = Effect.fn("QueuedMessageService.dispatchMessage")(function* (
    message: QueuedMessage,
    carried: ReadonlyArray<QueuedMessage>,
  ) {
    const dispatched = yield* sendMessage(message).pipe(Effect.exit);
    if (Exit.isSuccess(dispatched)) {
      yield* markSent(carried.map(({ id }) => id));
      return true;
    }
    const error = Option.getOrUndefined(Cause.findErrorOption(dispatched.cause));
    const failureMessage =
      error?._tag === "OrchestratorThreadNotActiveError" && error.state === "archived"
        ? ARCHIVED_WHEN_DUE
        : error !== undefined &&
            typeof error === "object" &&
            "message" in error &&
            typeof error.message === "string" &&
            error.message.trim().length > 0
          ? error.message.trim()
          : (Cause.pretty(dispatched.cause)
              .split(/\r?\n/)
              .find((line) => line.trim().length > 0) ?? String(dispatched.cause));
    for (const { id } of carried) {
      yield* markFailed(id, failureMessage);
    }
    return false;
  });

  const claimAndDispatch = Effect.fn("QueuedMessageService.claimAndDispatch")(function* (
    batch: MessageBatch,
    thread: OrchestrationV2ThreadShell,
    priority: number,
  ) {
    // Batched messages share a model, and only timed ones batch, so the first speaks for all.
    const [message] = batch;
    const instanceId = message.sendContext.modelSelection?.instanceId ?? thread.providerInstanceId;
    const model = message.sendContext.modelSelection?.model ?? thread.modelSelection?.model;
    const paceSlot = yield* pacePacer.tryAcquire({
      source: QUEUED_PACE_PACER_SOURCE,
      instanceId,
      model,
      priority,
    });
    if (!paceSlot.acquired) {
      yield* setPaceHeld(batch, true);
      if (message.trigger.type === "window-reset") {
        triggeredResetIds.add(message.id);
      }
      return {
        outcome: "pace-deferred" as const,
        accountKey: UsagePacePacer.isAccountContentionDeferral(paceSlot.reason)
          ? paceSlot.accountKey
          : null,
      };
    }
    const paceToken = paceSlot.token;
    let resetToken: number | null = null;
    if (message.trigger.type === "window-reset") {
      const slot = yield* resetPacer.tryAcquire(QUEUED_RESET_PACER_SOURCE, priority);
      if (!slot.acquired) {
        if (paceToken !== null) yield* pacePacer.release(paceToken);
        triggeredResetIds.add(message.id);
        return { outcome: "reset-deferred" as const, accountKey: null };
      }
      resetToken = slot.token;
    }
    const [first, ...rest] = yield* claim(batch);
    if (first === undefined) {
      if (resetToken !== null) yield* resetPacer.release(resetToken);
      if (paceToken !== null) yield* pacePacer.release(paceToken);
      triggeredResetIds.delete(message.id);
      return { outcome: "skipped" as const, accountKey: null };
    }
    triggeredResetIds.delete(message.id);
    const nowMs = yield* Clock.currentTimeMillis;
    const sent = yield* dispatchMessage(
      rest.length === 0
        ? labelLateMessage(first, nowMs)
        : combineTimedMessages([first, ...rest], nowMs),
      [first, ...rest],
    );
    if (!sent) {
      if (resetToken !== null) yield* resetPacer.release(resetToken);
      if (paceToken !== null) yield* pacePacer.release(paceToken);
    }
    return { outcome: "dispatched" as const, accountKey: null };
  });

  /** Silent: clients have no use for it, and a busy window would write to every stream. */
  const saveObservedTrigger = Effect.fn("QueuedMessageService.saveObservedTrigger")(function* (
    row: QueuedMessageRow,
    trigger: QueuedMessageTrigger,
  ) {
    yield* sql`
      UPDATE fork_queued_messages
      SET trigger_json = ${encodeTrigger(trigger)}
      WHERE id = ${row.id} AND status = 'pending' AND trigger_json = ${row.triggerJson}
    `.pipe(Effect.mapError(toQueuedError("Failed to save queued message trigger")));
  });

  const reactorTick = Effect.gen(function* () {
    const rows = yield* selectRows(undefined, "pending");
    if (rows.length === 0) {
      triggeredResetIds.clear();
      yield* resetPacer.setWaitingPriority(QUEUED_RESET_PACER_SOURCE, null);
      yield* pacePacer.setWaitingPriorities(QUEUED_PACE_PACER_SOURCE, new Map());
      return;
    }
    const pendingIds = new Set(rows.map((row) => row.id));
    for (const id of triggeredResetIds) {
      if (!pendingIds.has(id)) triggeredResetIds.delete(id);
    }
    const limitsByInstance = usageLimitsByInstance(yield* providerRegistry.getProviders);
    const nowMs = yield* Clock.currentTimeMillis;
    const threadShells = new Map<string, OrchestrationV2ThreadShell | null>();
    const awaitedThreads = new Map<string, Parameters<typeof threadBlockReleased>[1]>();
    // Cached per tick inside reactorTick so awaited and target threads are read once.
    const loadThreadShell = Effect.fnUntraced(function* (threadId: ThreadId) {
      if (threadShells.has(threadId)) {
        return threadShells.get(threadId) ?? null;
      }
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(toQueuedError("Failed to read a queued message's thread")));
      threadShells.set(threadId, shell);
      return shell;
    });
    const dueEntries: Array<{
      readonly message: QueuedMessage;
      readonly thread: OrchestrationV2ThreadShell;
      readonly priority: number;
    }> = [];
    for (const row of rows) {
      const decoded = decodeQueuedMessageRow(row);
      if ("error" in decoded) {
        // Retire it visibly instead of re-evaluating it forever.
        triggeredResetIds.delete(row.id);
        yield* markFailed(row.id, decoded.error);
        continue;
      }
      const trigger = observeTriggerWindow(decoded.message.trigger, nowMs, limitsByInstance);
      if (trigger !== decoded.message.trigger) {
        yield* saveObservedTrigger(row, trigger);
      }
      if (trigger.type === "thread" && trigger.environmentId === undefined) {
        awaitedThreads.set(trigger.threadId, yield* loadThreadShell(trigger.threadId));
      } else if (trigger.type === "thread" && trigger.environmentId !== undefined) {
        const waiter = yield* loadThreadShell(decoded.message.threadId);
        // Never waits on the network: a peer that is slow to answer is read on a later tick.
        const state =
          waiter === null
            ? undefined
            : yield* linked.peek({
                waiter,
                environmentId: trigger.environmentId,
                threadId: trigger.threadId,
              });
        if (state?.kind === "found") awaitedThreads.set(awaitedThreadKey(trigger), state.thread);
        if (state?.kind === "gone") awaitedThreads.set(awaitedThreadKey(trigger), null);
      }
      const due =
        (trigger.type === "window-reset" && triggeredResetIds.has(row.id)) ||
        isTriggerDue(trigger, nowMs, limitsByInstance, awaitedThreads);
      if (!due) {
        yield* setPaceHeld([decoded.message], false);
        continue;
      }
      // The orchestrator refuses both states too. Reading first leaves a row unclaimed, and cancels
      // rather than fails one whose thread is gone.
      const thread = yield* loadThreadShell(decoded.message.threadId);
      if (thread === null) {
        triggeredResetIds.delete(decoded.message.id);
        yield* cancelForDeletedThread(decoded.message.threadId);
        continue;
      }
      if (thread.archivedAt !== null) {
        triggeredResetIds.delete(decoded.message.id);
        yield* markFailed(decoded.message.id, ARCHIVED_WHEN_DUE);
        continue;
      }
      dueEntries.push({ message: decoded.message, thread, priority: thread.priority ?? 0 });
    }
    // Highest thread priority first; `selectRows` already breaks ties by created_at ASC.
    const orderedDue = dueEntries.toSorted((left, right) => right.priority - left.priority);
    const initialResetPriority =
      orderedDue.find((entry) => entry.message.trigger.type === "window-reset")?.priority ?? null;
    yield* resetPacer.setWaitingPriority(QUEUED_RESET_PACER_SOURCE, initialResetPriority);
    let remainingResetPriority: number | null = null;
    const remainingPacePriorities = new Map<string, number>();
    // A thread's timed messages all go in the place of its first, joined into as few turns as fit.
    const batches = orderedDue.flatMap(({ message, thread, priority }) => {
      if (message.trigger.type !== "at") return [{ batch: [message] as const, thread, priority }];
      const timed = orderedDue
        .map((entry) => entry.message)
        .filter((other) => other.threadId === message.threadId && other.trigger.type === "at");
      return timed[0] === message
        ? batchTimedMessages(timed, nowMs).map((batch) => ({ batch, thread, priority }))
        : [];
    });
    for (const { batch, thread, priority } of batches) {
      const result = yield* claimAndDispatch(batch, thread, priority);
      if (result.outcome === "reset-deferred") {
        remainingResetPriority =
          remainingResetPriority === null ? priority : Math.max(remainingResetPriority, priority);
      } else if (result.outcome === "pace-deferred" && result.accountKey !== null) {
        const previous = remainingPacePriorities.get(result.accountKey);
        remainingPacePriorities.set(
          result.accountKey,
          previous === undefined ? priority : Math.max(previous, priority),
        );
      }
    }
    yield* resetPacer.setWaitingPriority(QUEUED_RESET_PACER_SOURCE, remainingResetPriority);
    yield* pacePacer.setWaitingPriorities(QUEUED_PACE_PACER_SOURCE, remainingPacePriorities);
  });

  const sweepRestorable = Effect.gen(function* () {
    const now = yield* nowIso;
    const expired = yield* sql`
      SELECT ${rowColumns}
      FROM fork_queued_messages
      WHERE status = 'cancelled' AND restorable_until <= ${now}
    `.pipe(Effect.mapError(toQueuedError("Failed to load expired queued messages")));
    for (const row of expired as unknown as ReadonlyArray<QueuedMessageRow>) {
      yield* discardRow(row);
    }
  });

  // A row left `sending` by a crash went out if its thread has the message. If not, part of the
  // send may still have happened, so it is retired with a reason, never re-sent.
  yield* Effect.gen(function* () {
    const stuck = yield* selectRows(undefined, "sending");
    for (const row of stuck) {
      const reached = yield* reachedThread(row).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to check an interrupted queued message", {
            detail: String(cause),
          }).pipe(Effect.as(false)),
        ),
      );
      yield* reached
        ? markSent([row.id])
        : markFailed(row.id, "Interrupted by a server restart while sending");
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to retire interrupted queued messages", {
        detail: String(cause),
      }),
    ),
  );

  // A failed row never comes due again, so this is the only thing that ever finds it.
  yield* Effect.gen(function* () {
    const rows = yield* sql<{ readonly threadId: string }>`
      SELECT DISTINCT thread_id AS "threadId"
      FROM fork_queued_messages
      WHERE status IN ('pending', 'failed') OR ${isRestorable}
    `;
    for (const row of rows) {
      const threadId = ThreadId.make(row.threadId);
      if ((yield* threads.getThreadShell(threadId)) === null) {
        yield* cancelForDeletedThread(threadId);
      }
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to clear queued messages on deleted threads", {
        detail: String(cause),
      }),
    ),
  );

  yield* sweepRestorable.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to sweep cancelled queued messages", { detail: String(cause) }),
    ),
    Effect.andThen(reactorTick),
    Effect.catchCause((cause) =>
      Effect.logWarning("Queued message reactor tick failed", { detail: String(cause) }),
    ),
    Effect.flatMap(() => Effect.sleep(REACTOR_TICK)),
    Effect.forever,
    Effect.forkIn(serviceScope),
  );

  return QueuedMessageService.of({
    enqueue,
    enqueueForThread,
    update,
    setModelSelection,
    cancel,
    cancelForThread,
    discard,
    sendNow,
    requeue,
    cancelForDeletedThread,
    list,
    streamMessages,
  });
});

export const layer = Layer.effect(QueuedMessageService, make);
