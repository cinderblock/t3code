import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { QueuedMessageId } from "./queuedMessage.ts";

/**
 * Moving everything saved on one model to another: settings, project overrides, favorites,
 * scheduled tasks, waiting messages, and threads.
 */

/** Names the provider instance too, so the same model under another account is never touched. */
export const ModelMigrationModel = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type ModelMigrationModel = typeof ModelMigrationModel.Type;

export const ModelMigrationSetting = Schema.Literals([
  "defaultModelSelection",
  "fallbackModelSelection",
  "textGenerationModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "speechPostProcessingModelSelection",
]);
export type ModelMigrationSetting = typeof ModelMigrationSetting.Type;

export const ModelMigrationProjectSetting = Schema.Literals([
  "defaultModelSelection",
  "textGenerationModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
]);
export type ModelMigrationProjectSetting = typeof ModelMigrationProjectSetting.Type;

/** One place a model is saved. */
export const ModelMigrationTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("setting"), setting: ModelMigrationSetting }),
  Schema.Struct({
    kind: Schema.Literal("project-setting"),
    projectId: ProjectId,
    setting: ModelMigrationProjectSetting,
  }),
  Schema.Struct({ kind: Schema.Literal("favorite") }),
  Schema.Struct({ kind: Schema.Literal("scheduled-task"), taskId: ScheduledTaskId }),
  Schema.Struct({
    kind: Schema.Literal("send-later"),
    messageId: QueuedMessageId,
    threadId: ThreadId,
  }),
  Schema.Struct({ kind: Schema.Literal("queued-run"), threadId: ThreadId, runId: RunId }),
  Schema.Struct({ kind: Schema.Literal("thread"), threadId: ThreadId }),
]);
export type ModelMigrationTarget = typeof ModelMigrationTarget.Type;

/**
 * Also the order items move in. A waiting message puts its thread back on the message's model when
 * it sends, so waiting messages move before threads.
 */
export const ModelMigrationKind = Schema.Literals([
  "setting",
  "project-setting",
  "favorite",
  "scheduled-task",
  "send-later",
  "queued-run",
  "thread",
]);
export type ModelMigrationKind = typeof ModelMigrationKind.Type;

export const ModelMigrationOptionChange = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.String,
  /**
   * `dropped`: the new model has no such option. `changed`: it lacks the chosen value, so its default
   * applies. `kept`: never chosen, and the two defaults differ, so the old default is saved.
   */
  change: Schema.Literals(["dropped", "changed", "kept"]),
  from: Schema.Union([Schema.String, Schema.Boolean]),
  to: Schema.NullOr(Schema.Union([Schema.String, Schema.Boolean])),
});
export type ModelMigrationOptionChange = typeof ModelMigrationOptionChange.Type;

export const ModelMigrationItem = Schema.Struct({
  /** Stable per place, and starts with its kind and a colon. */
  key: TrimmedNonEmptyString,
  target: ModelMigrationTarget,
  /** The thread, task, or project's name; empty for a machine setting or a favorite. */
  title: Schema.String,
  state: Schema.optional(
    Schema.Literals(["running", "settled", "snoozed", "archived", "paused", "failed"]),
  ),
  before: ModelSelection,
  after: ModelSelection,
  optionChanges: Schema.Array(ModelMigrationOptionChange),
});
export type ModelMigrationItem = typeof ModelMigrationItem.Type;

export const ModelMigrationLeftOut = Schema.Struct({
  reason: Schema.Literals(["provider_subagent", "moved_away", "deleted"]),
  count: NonNegativeInt,
});
export type ModelMigrationLeftOut = typeof ModelMigrationLeftOut.Type;

export const ModelMigrationPreviewInput = Schema.Struct({
  from: ModelMigrationModel,
  to: ModelMigrationModel,
});
export type ModelMigrationPreviewInput = typeof ModelMigrationPreviewInput.Type;

export const ModelMigrationPreviewResult = Schema.Struct({
  items: Schema.Array(ModelMigrationItem),
  leftOut: Schema.Array(ModelMigrationLeftOut),
});
export type ModelMigrationPreviewResult = typeof ModelMigrationPreviewResult.Type;

export const ModelMigrationApplyInput = Schema.Struct({
  ...ModelMigrationPreviewInput.fields,
  /** Item keys to leave alone, or a kind to leave all of its items. */
  exclude: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type ModelMigrationApplyInput = typeof ModelMigrationApplyInput.Type;

/**
 * `busy` clears once the thread's turn ends. `changed`: something else edited the item first, so it
 * was left alone.
 */
export const ModelMigrationOutcome = Schema.Literals([
  "moved",
  "busy",
  "denied",
  "changed",
  "failed",
]);
export type ModelMigrationOutcome = typeof ModelMigrationOutcome.Type;

export const ModelMigrationItemResult = Schema.Struct({
  key: TrimmedNonEmptyString,
  target: ModelMigrationTarget,
  title: Schema.String,
  outcome: ModelMigrationOutcome,
  /** Set unless it moved. */
  reason: Schema.optional(Schema.String),
});
export type ModelMigrationItemResult = typeof ModelMigrationItemResult.Type;

export const ModelMigrationId = TrimmedNonEmptyString.pipe(Schema.brand("ModelMigrationId"));
export type ModelMigrationId = typeof ModelMigrationId.Type;

export const ModelMigrationResult = Schema.Struct({
  /** Null when nothing matched. */
  migrationId: Schema.NullOr(ModelMigrationId),
  results: Schema.Array(ModelMigrationItemResult),
});
export type ModelMigrationResult = typeof ModelMigrationResult.Type;

export const ModelMigrationUndoInput = Schema.Struct({ migrationId: ModelMigrationId });
export type ModelMigrationUndoInput = typeof ModelMigrationUndoInput.Type;

export const ModelMigrationRecord = Schema.Struct({
  migrationId: ModelMigrationId,
  from: ModelMigrationModel,
  to: ModelMigrationModel,
  createdAt: IsoDateTime,
  /** How many items an undo would still try to put back. */
  undoable: NonNegativeInt,
});
export type ModelMigrationRecord = typeof ModelMigrationRecord.Type;

export const ModelMigrationOverviewResult = Schema.Struct({
  /** How many items each model in use has. */
  usage: Schema.Array(Schema.Struct({ ...ModelMigrationModel.fields, count: NonNegativeInt })),
  /** The latest migrations an undo can still act on, newest first. */
  recent: Schema.Array(ModelMigrationRecord),
});
export type ModelMigrationOverviewResult = typeof ModelMigrationOverviewResult.Type;

export class ModelMigrationError extends Schema.TaggedError<ModelMigrationError>()(
  "ModelMigrationError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}
