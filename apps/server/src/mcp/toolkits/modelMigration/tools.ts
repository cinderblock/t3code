import {
  EnvironmentId,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import {
  ModelMigrationId,
  ModelMigrationItem,
  ModelMigrationItemResult,
  ModelMigrationKind,
  ModelMigrationLeftOut,
  ModelMigrationModel,
  ModelMigrationOptionChange,
  ModelMigrationOverviewResult,
} from "@t3tools/contracts/modelMigration";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ModelMigrationService from "../../../modelMigration/ModelMigrationService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const CountByKind = Schema.Array(
  Schema.Struct({ kind: ModelMigrationKind, count: NonNegativeInt }),
);

const ModelMigrateEnvironment = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  /** Set when nothing was done there. */
  error: Schema.optionalKey(Schema.String),
  usage: Schema.optionalKey(ModelMigrationOverviewResult.fields.usage),
  recent: Schema.optionalKey(ModelMigrationOverviewResult.fields.recent),
  matches: Schema.optionalKey(CountByKind),
  optionChanges: Schema.optionalKey(
    Schema.Array(Schema.Struct({ ...ModelMigrationOptionChange.fields, count: NonNegativeInt })),
  ),
  leftOut: Schema.optionalKey(Schema.Array(ModelMigrationLeftOut)),
  items: Schema.optionalKey(Schema.Array(ModelMigrationItem)),
  migrationId: Schema.optionalKey(ModelMigrationId),
  moved: Schema.optionalKey(CountByKind),
  notMoved: Schema.optionalKey(
    Schema.Array(ModelMigrationItemResult.mapFields(({ target: _target, ...fields }) => fields)),
  ),
});
export type ModelMigrateEnvironment = typeof ModelMigrateEnvironment.Type;

const ModelMigrateTool = Tool.make("t3_model_migrate", {
  description:
    "Move everything saved on one model to another, such as when a new model comes out: default and helper models, project overrides, favorites, scheduled tasks (paused too), waiting messages, and threads (settled and archived too). list: models in use and moves that can be undone. preview: what would move and which options change; show the user this first. apply: move it, unless `exclude` names it. Running turns finish on their old model; `busy` ones need another apply once idle. undo: put a move back by `migrationId`. Never moves history, or anything on another provider instance.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals(["list", "preview", "apply", "undo"]),
    everywhere: Schema.optional(
      Schema.Boolean.annotate({
        description: "Also every linked environment. Not for undo.",
      }),
    ),
    from: Schema.optional(ModelMigrationModel),
    to: Schema.optional(ModelMigrationModel),
    exclude: Schema.optional(
      Schema.Array(TrimmedNonEmptyString).annotate({
        description: "Kinds, or item keys from a detailed preview.",
      }),
    ),
    details: Schema.optional(
      Schema.Boolean.annotate({ description: "List every item in a preview." }),
    ),
    migrationId: Schema.optional(ModelMigrationId),
  }),
  success: Schema.Struct({ environments: Schema.Array(ModelMigrateEnvironment) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    ModelMigrationService.ModelMigrationService,
    ScheduledTaskService.ScheduledTaskService,
  ],
})
  .annotate(Tool.Title, "Move to another model")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, false);

export const ModelMigrationToolkit = Toolkit.make(ModelMigrateTool);
