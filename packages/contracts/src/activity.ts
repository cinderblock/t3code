import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { OrchestrationV2CreationSource } from "./orchestrationV2.ts";
import { OrchestratorMcpEnvironmentTarget } from "./orchestratorMcp.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** The longest span one activity read covers, so a read stays a bounded query. */
export const ACTIVITY_READ_MAX_DAYS = 31;

/**
 * A message the user typed into a thread here, without its text. `typedAt` is when it was
 * written; a queued message is sent later, at `sentAt`.
 */
export const ActivityTypedMessage = Schema.Struct({
  messageId: MessageId,
  threadId: ThreadId,
  projectId: ProjectId,
  /** The folder the thread works in: its worktree, else its project's root. */
  cwd: Schema.NullOr(Schema.String),
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
  /** The provider's own conversation id for the run the message started, such as a Claude session id. */
  nativeSessionId: Schema.NullOr(Schema.String),
  creationSource: OrchestrationV2CreationSource,
  typedAt: IsoDateTime,
  sentAt: IsoDateTime,
});
export type ActivityTypedMessage = typeof ActivityTypedMessage.Type;

export const ActivityReadInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  since: IsoDateTime.annotate({ description: "Start, inclusive, as an ISO time." }),
  until: IsoDateTime.annotate({
    description: `End, exclusive, as an ISO time. At most ${ACTIVITY_READ_MAX_DAYS} days after since.`,
  }),
});
export type ActivityReadInput = typeof ActivityReadInput.Type;

/** At most this many intervals in one report; a client sends them as they close. */
export const ACTIVITY_RECORD_MAX_INTERVALS = 50;

/**
 * Time a client had this thread in front of the user: the window focused and visible, the
 * thread shown, and input recently. The client makes `id`; sending it again with a later end
 * extends the interval.
 */
export const ActivityIntervalReport = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  threadId: ThreadId,
  startedAt: IsoDateTime,
  endedAt: IsoDateTime,
});
export type ActivityIntervalReport = typeof ActivityIntervalReport.Type;

export const ActivityRecordInput = Schema.Struct({
  intervals: Schema.Array(ActivityIntervalReport).check(
    Schema.isMaxLength(ACTIVITY_RECORD_MAX_INTERVALS),
  ),
});
export type ActivityRecordInput = typeof ActivityRecordInput.Type;

export const ActivityRecordResult = Schema.Struct({
  /** Zero while this environment has recording turned off. */
  recorded: NonNegativeInt,
});
export type ActivityRecordResult = typeof ActivityRecordResult.Type;

export class ActivityRecordError extends Schema.TaggedError<ActivityRecordError>()(
  "ActivityRecordError",
  { message: Schema.String },
) {}

/** A recorded interval, with the thread's folder now and who recorded it. */
export const ActivityInterval = Schema.Struct({
  id: Schema.String,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  cwd: Schema.NullOr(Schema.String),
  nativeSessionId: Schema.NullOr(Schema.String),
  sessionId: Schema.String,
  sessionLabel: Schema.String,
  startedAt: IsoDateTime,
  endedAt: IsoDateTime,
});
export type ActivityInterval = typeof ActivityInterval.Type;

export const ActivityReadResult = Schema.Struct({
  typed: Schema.Array(ActivityTypedMessage),
  /** Recorded while the environment's "Record active time" setting was on; overlapping the range. */
  intervals: Schema.Array(ActivityInterval),
});
export type ActivityReadResult = typeof ActivityReadResult.Type;
