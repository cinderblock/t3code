import {
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import { COMPOSER_CONTEXT_MAX_RECORDS } from "@t3tools/contracts/composerContext";
import type { QueuedMessage } from "@t3tools/contracts/queuedMessage";
import { expandAssistantCitationsForProvider } from "@t3tools/shared/assistantCitations";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import * as Equal from "effect/Equal";

/** Messages that go out as one turn. */
export type MessageBatch = readonly [QueuedMessage, ...ReadonlyArray<QueuedMessage>];

/** Later than a reactor tick or a slow dispatch explains. */
const LATE_AFTER_MS = 5 * 60_000;

const dueMs = (message: QueuedMessage) =>
  message.trigger.type === "at" ? Date.parse(message.trigger.at) : Number.NaN;

/** A provider only reads a command at the very start of a message, so nothing may precede it. */
const isCommand = (message: QueuedMessage) => message.text.trimStart().startsWith("/");

const bodyText = (message: QueuedMessage) =>
  message.text.length === 0 && (message.attachments ?? []).length > 0
    ? ATTACHMENT_ONLY_BOOTSTRAP_PROMPT
    : message.text;

const formatLateness = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h`;
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
};

const dueLabel = (message: QueuedMessage, nowMs: number) => {
  if (message.trigger.type !== "at") return "";
  const lateMs = nowMs - dueMs(message);
  const held = message.paceHeldSince === undefined ? "" : ", held for usage pace";
  const sent = lateMs < LATE_AFTER_MS ? "sent on time" : `sent ${formatLateness(lateMs)} late`;
  return `Scheduled for ${message.trigger.at}, ${sent}${lateMs < LATE_AFTER_MS ? "" : held}`;
};

/** One timed message as it goes out. Only a late one changes, by a line saying so. */
export function labelLateMessage(message: QueuedMessage, nowMs: number): QueuedMessage {
  const late = nowMs - dueMs(message) >= LATE_AFTER_MS;
  if (!late || isCommand(message)) return message;
  const labelled = { ...message, text: `[${dueLabel(message, nowMs)}]\n\n${bodyText(message)}` };
  return fitsOneTurn(labelled) ? labelled : message;
}

/** Several timed messages as one, in the order given, under the first one's sender and model. */
export function combineTimedMessages(messages: MessageBatch, nowMs: number): QueuedMessage {
  const [first] = messages;
  const sections = messages.map((message, index) => {
    const names = (message.attachments ?? []).map((attachment) => attachment.name);
    const files = names.length === 0 ? "" : `\nAttachments: ${names.join(", ")}`;
    const label = `[${index + 1} of ${messages.length}] ${dueLabel(message, nowMs)}`;
    return `${label}${files}\n\n${bodyText(message)}`;
  });
  const records = new Map(
    messages.flatMap((message) =>
      (message.context?.records ?? []).map((record) => [record.contextId, record] as const),
    ),
  );
  return {
    ...first,
    text: [
      `[${messages.length} scheduled messages were due for this thread, so they were sent together, oldest first.]`,
      ...sections,
    ].join("\n\n"),
    attachments: messages.flatMap((message) => message.attachments ?? []),
    ...(records.size === 0 ? {} : { context: { version: 1, records: [...records.values()] } }),
    sendContext: messages.some((message) => message.sendContext.keepFullHistory === true)
      ? { ...first.sendContext, keepFullHistory: true }
      : first.sendContext,
  };
}

function fitsOneTurn(message: QueuedMessage): boolean {
  return (
    expandAssistantCitationsForProvider(message.text).length <=
      PROVIDER_SEND_TURN_MAX_INPUT_CHARS &&
    (message.context?.records.length ?? 0) <= COMPOSER_CONTEXT_MAX_RECORDS &&
    getProviderAttachmentLimitError(message.attachments ?? []) === undefined
  );
}

const sender = (message: QueuedMessage) => (message.origin === "agent" ? "agent" : "user");

function canJoin(batch: MessageBatch, next: QueuedMessage, nowMs: number): boolean {
  const [first] = batch;
  const records = batch.flatMap((message) => message.context?.records ?? []);
  const conflicts = (next.context?.records ?? []).some((record) =>
    records.some((other) => other.contextId === record.contextId && !Equal.equals(other, record)),
  );
  return (
    !conflicts &&
    !isCommand(first) &&
    !isCommand(next) &&
    // One turn has one author, so joining would pass an agent's words off as the user's.
    sender(first) === sender(next) &&
    first.context?.guest === undefined &&
    next.context?.guest === undefined &&
    Equal.equals(first.sendContext.modelSelection, next.sendContext.modelSelection) &&
    Equal.equals(first.sendContext.launch, next.sendContext.launch) &&
    fitsOneTurn(combineTimedMessages([...batch, next], nowMs))
  );
}

/**
 * One thread's due timed messages, split into the turns that deliver them in due order. Only
 * neighbours join, since a turn that skipped over a message would deliver it out of order.
 */
export function batchTimedMessages(
  messages: ReadonlyArray<QueuedMessage>,
  nowMs: number,
): ReadonlyArray<MessageBatch> {
  const batches: Array<MessageBatch> = [];
  for (const message of messages.toSorted((left, right) => dueMs(left) - dueMs(right))) {
    const last = batches.at(-1);
    if (last !== undefined && canJoin(last, message, nowMs)) {
      batches[batches.length - 1] = [...last, message];
    } else {
      batches.push([message]);
    }
  }
  return batches;
}
