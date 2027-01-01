import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  ModelMigrationError,
  ModelMigrationId,
  type ModelMigrationApplyInput,
  type ModelMigrationItem,
  type ModelMigrationItemResult,
  ModelMigrationKind,
  type ModelMigrationLeftOut,
  ModelMigrationModel,
  type ModelMigrationOverviewResult,
  type ModelMigrationPreviewInput,
  type ModelMigrationPreviewResult,
  ModelMigrationProjectSetting,
  type ModelMigrationResult,
  ModelMigrationSetting,
  ModelMigrationTarget,
  type ModelMigrationUndoInput,
} from "@t3tools/contracts/modelMigration";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  carryModelSelection,
  modelSelectionCommandType,
  modelSelectionsEqual,
} from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as Project from "../project/ProjectService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as QueuedMessages from "../queue/QueuedMessageService.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as Settings from "../serverSettings.ts";

const TargetJson = Schema.fromJsonString(ModelMigrationTarget);
const SelectionJson = Schema.fromJsonString(ModelSelection);
const ModelJson = Schema.fromJsonString(ModelMigrationModel);
const encodeTarget = Schema.encodeSync(TargetJson);
const encodeSelection = Schema.encodeSync(SelectionJson);
const encodeModel = Schema.encodeSync(ModelJson);
const decodeItemRow = Schema.decodeUnknownEffect(
  Schema.Struct({
    key: Schema.String,
    title: Schema.String,
    target: TargetJson,
    before: SelectionJson,
    after: Schema.NullOr(SelectionJson),
  }),
);
const decodeMigrationRow = Schema.decodeUnknownEffect(
  Schema.Struct({
    migrationId: ModelMigrationId,
    from: ModelJson,
    to: ModelJson,
    createdAt: Schema.String,
    undoable: Schema.Number,
  }),
);

const RECENT_LIMIT = 5;
/** A waiting message can start while a migration runs and put its thread back, so look again. */
const PASSES = 2;

type Outcome = Pick<ModelMigrationItemResult, "outcome" | "reason">;
const MOVED: Outcome = { outcome: "moved" };
const CHANGED: Outcome = { outcome: "changed", reason: "It changed in the meantime." };

/** Answers why a caller may not change a target, or null when it may. */
export type ModelMigrationPermit = (target: ModelMigrationTarget) => Effect.Effect<string | null>;
const anyone: ModelMigrationPermit = () => Effect.succeed(null);

/** One place a model is saved, before anything is decided about it. */
interface ModelUse {
  readonly target: ModelMigrationTarget;
  readonly title: string;
  readonly state?: ModelMigrationItem["state"];
  readonly selection: ModelSelection;
}

function modelMigrationKey(target: ModelMigrationTarget): string {
  switch (target.kind) {
    case "setting":
      return `setting:${target.setting}`;
    case "project-setting":
      return `project-setting:${target.projectId}:${target.setting}`;
    case "favorite":
      return "favorite:model";
    case "scheduled-task":
      return `scheduled-task:${target.taskId}`;
    case "send-later":
      return `send-later:${target.messageId}`;
    case "queued-run":
      return `queued-run:${target.runId}`;
    case "thread":
      return `thread:${target.threadId}`;
  }
}

const isOn = (selection: ModelSelection, { instanceId, model }: ModelMigrationModel) =>
  selection.instanceId === instanceId && selection.model === model;

const failed = (message: string) => (cause: unknown) => new ModelMigrationError({ message, cause });

/** The options always go along: a settings patch without them would keep the old ones. */
const withOptions = (selection: ModelSelection): ModelSelection => ({
  ...selection,
  options: selection.options ?? [],
});

function settingsUses(settings: ServerSettings, titles: ReadonlyMap<string, string>) {
  const uses: Array<ModelUse> = [];
  for (const setting of ModelMigrationSetting.literals) {
    const selection = settings[setting];
    if (selection !== null)
      uses.push({ target: { kind: "setting", setting }, title: "", selection });
  }
  for (const [id, overrides] of Object.entries(settings.projectSettingsOverrides)) {
    const projectId = ProjectId.make(id);
    for (const setting of ModelMigrationProjectSetting.literals) {
      const selection = overrides[setting];
      if (selection == null) continue;
      uses.push({
        target: { kind: "project-setting", projectId, setting },
        title: titles.get(id) ?? id,
        selection,
      });
    }
  }
  for (const { provider, model } of settings.favorites ?? []) {
    uses.push({
      target: { kind: "favorite" },
      title: "",
      selection: { instanceId: provider, model },
    });
  }
  return uses;
}

/** Swaps `from` for `to` where it stands. A null side is a favorite that was, or becomes, absent. */
function replaceFavorite(
  favorites: NonNullable<ServerSettings["favorites"]>,
  from: ModelSelection | null,
  to: ModelSelection | null,
) {
  const matches = (selection: ModelSelection | null, favorite: (typeof favorites)[number]) =>
    selection !== null &&
    favorite.provider === selection.instanceId &&
    favorite.model === selection.model;
  if (to !== null && favorites.some((favorite) => matches(to, favorite))) return null;
  const added = to === null ? [] : [{ provider: to.instanceId, model: to.model }];
  if (from === null) return [...favorites, ...added];
  if (!favorites.some((favorite) => matches(from, favorite))) return null;
  return favorites.flatMap((favorite) => (matches(from, favorite) ? added : [favorite]));
}

export class ModelMigrationService extends Context.Service<
  ModelMigrationService,
  {
    /** How many places each model is saved in, and the migrations that can still be undone. */
    readonly overview: Effect.Effect<ModelMigrationOverviewResult, ModelMigrationError>;
    /** Everything saved on `from` and what each would become. Writes nothing. */
    readonly preview: (
      input: ModelMigrationPreviewInput,
    ) => Effect.Effect<ModelMigrationPreviewResult, ModelMigrationError>;
    /**
     * Finds the matches again and moves them, except the excluded ones. One failure doesn't stop
     * the rest, and running it again picks up whatever is still on `from`.
     */
    readonly apply: (
      input: ModelMigrationApplyInput,
      permit?: ModelMigrationPermit,
    ) => Effect.Effect<ModelMigrationResult, ModelMigrationError>;
    /** Puts back what a migration changed, leaving anything changed again since. */
    readonly undo: (
      input: ModelMigrationUndoInput,
      permit?: ModelMigrationPermit,
    ) => Effect.Effect<ModelMigrationResult, ModelMigrationError>;
  }
>()("t3/modelMigration/ModelMigrationService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const settings = yield* Settings.ServerSettingsService;
  const projects = yield* Project.ProjectService;
  const providers = yield* ProviderRegistry;
  const tasks = yield* ScheduledTasks.ScheduledTaskService;
  const messages = yield* QueuedMessages.QueuedMessageService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const oneAtATime = yield* Semaphore.make(1);

  const collect = Effect.fn("ModelMigrationService.collect")(function* () {
    const [current, snapshot, scheduled, queued, threadUses] = yield* Effect.all([
      settings.getSettings,
      projects.snapshot,
      tasks.list(),
      messages.list({}),
      projections.listModelUses(),
    ]).pipe(Effect.mapError(failed("Could not read where models are used.")));
    const titles = new Map(
      snapshot.projects.map((project) => [project.id as string, project.title]),
    );
    const threadTitles = new Map(threadUses.map((use) => [use.threadId as string, use.title]));
    const uses = settingsUses(current, titles);
    for (const task of scheduled.tasks) {
      uses.push({
        target: { kind: "scheduled-task", taskId: task.id },
        title: task.title,
        ...(task.enabled ? {} : { state: "paused" as const }),
        selection: task.modelSelection,
      });
    }
    for (const message of queued.messages) {
      const { modelSelection } = message.sendContext;
      if (modelSelection === undefined) continue;
      if (message.status !== "pending" && message.status !== "failed") continue;
      uses.push({
        target: { kind: "send-later", messageId: message.id, threadId: message.threadId },
        title: threadTitles.get(message.threadId) ?? "",
        ...(message.status === "failed" ? { state: "failed" as const } : {}),
        selection: modelSelection,
      });
    }
    const leftOut: Array<(typeof threadUses)[number]> = [];
    for (const use of threadUses) {
      if (use.leftOut !== undefined) {
        if (use.runId === null) leftOut.push(use);
        continue;
      }
      uses.push({
        target:
          use.runId === null
            ? { kind: "thread", threadId: use.threadId }
            : { kind: "queued-run", threadId: use.threadId, runId: use.runId },
        title: use.title,
        ...(use.state === undefined ? {} : { state: use.state }),
        selection: use.modelSelection,
      });
    }
    return { uses, leftOut };
  });

  /** Both sides' provider entries, once `to` is known to be a model that can run here. */
  const resolve = Effect.fn("ModelMigrationService.resolve")(function* ({
    from,
    to,
  }: ModelMigrationPreviewInput) {
    if (from.instanceId === to.instanceId && from.model === to.model) {
      return yield* new ModelMigrationError({ message: "Choose two different models." });
    }
    const listed = yield* providers.getProviders;
    const find = ({ instanceId, model }: ModelMigrationModel) => {
      const provider = listed.find((candidate) => candidate.instanceId === instanceId);
      return { provider, model: provider?.models.find((candidate) => candidate.slug === model) };
    };
    const target = find(to);
    if (target.provider?.enabled !== true || target.model === undefined) {
      return yield* new ModelMigrationError({
        message: `${to.model} is not available from ${to.instanceId} here.`,
      });
    }
    return {
      driver: target.provider.driver as ServerProvider["driver"],
      fromCapabilities: find(from).model?.capabilities,
      toCapabilities: target.model.capabilities,
    };
  });

  const matching = (
    uses: ReadonlyArray<ModelUse>,
    { from, to }: ModelMigrationPreviewInput,
    resolved: Effect.Success<ReturnType<typeof resolve>>,
  ) =>
    uses
      .filter((use) => isOn(use.selection, from))
      .map((use): ModelMigrationItem => {
        const carried = carryModelSelection({ selection: use.selection, to, ...resolved });
        return {
          key: modelMigrationKey(use.target),
          target: use.target,
          title: use.title,
          ...(use.state === undefined ? {} : { state: use.state }),
          before: use.selection,
          after: carried.selection,
          optionChanges: use.target.kind === "favorite" ? [] : carried.changes,
        };
      })
      .toSorted(
        (left, right) =>
          ModelMigrationKind.literals.indexOf(left.target.kind) -
          ModelMigrationKind.literals.indexOf(right.target.kind),
      );

  const commandId = random.uuidV4().pipe(
    Effect.map((uuid) => CommandId.make(`server:model-migration:${uuid}`)),
    Effect.orDie,
  );

  const dispatched = <A>(
    dispatch: Effect.Effect<
      A,
      Effect.Error<ReturnType<ThreadManagement.ThreadManagementService["Service"]["dispatch"]>>
    >,
  ) =>
    dispatch.pipe(
      Effect.as(MOVED),
      Effect.catch((error) =>
        Effect.succeed<Outcome>({
          outcome:
            error._tag === "OrchestratorProviderSelectionBusyError"
              ? "busy"
              : error._tag === "OrchestratorThreadAboveModeLimitError"
                ? "denied"
                : "failed",
          reason:
            error._tag === "OrchestratorProviderSelectionBusyError"
              ? "Its turn is still running, and this provider can't change model until it ends."
              : (userFacingDispatchErrorMessage(error) ?? error.message),
        }),
      ),
    );

  const settled = <E extends { readonly message: string }>(saved: Effect.Effect<boolean, E>) =>
    saved.pipe(
      Effect.map((moved) => (moved ? MOVED : CHANGED)),
      Effect.catch((error) =>
        Effect.succeed<Outcome>({ outcome: "failed", reason: error.message }),
      ),
    );

  /** Changes one place from `expected` to `next`, unless it no longer holds `expected`. */
  const replace = Effect.fn("ModelMigrationService.replace")(function* (
    target: ModelMigrationTarget,
    expected: ModelSelection | null,
    next: ModelSelection | null,
  ): Effect.fn.Return<Outcome> {
    if (target.kind === "favorite") {
      const { favorites } = yield* settings.getSettings.pipe(
        Effect.orElseSucceed(() => ({ favorites: null })),
      );
      const replaced = replaceFavorite(favorites ?? [], expected, next);
      if (replaced === null) return CHANGED;
      let unchanged = false;
      return yield* settled(
        settings
          .updateSettings({ favorites: replaced }, (current) => {
            unchanged =
              current.favorites?.length === favorites?.length &&
              (current.favorites ?? []).every(
                (favorite, index) =>
                  favorite.provider === favorites?.[index]?.provider &&
                  favorite.model === favorites[index].model,
              );
            return unchanged;
          })
          .pipe(Effect.map(() => unchanged)),
      );
    }
    if (expected === null || next === null) return CHANGED;
    switch (target.kind) {
      case "setting": {
        let unchanged = false;
        return yield* settled(
          settings
            .updateSettings({ [target.setting]: withOptions(next) }, (current) => {
              const selection = current[target.setting];
              unchanged = selection !== null && modelSelectionsEqual(selection, expected);
              return unchanged;
            })
            .pipe(Effect.map(() => unchanged)),
        );
      }
      case "project-setting": {
        let unchanged = false;
        return yield* settled(
          settings
            .updateProjectSettingsOverrides(
              target.projectId,
              (current) => {
                const selection = current?.[target.setting];
                unchanged = selection != null && modelSelectionsEqual(selection, expected);
                return unchanged ? { ...current, [target.setting]: next } : (current ?? {});
              },
              { [target.setting]: next },
            )
            .pipe(Effect.map(() => unchanged)),
        );
      }
      case "scheduled-task":
        return yield* settled(
          tasks.setModelSelection({ id: target.taskId, expected, modelSelection: next }),
        );
      case "send-later":
        return yield* settled(
          messages.setModelSelection({ id: target.messageId, expected, modelSelection: next }),
        );
      case "queued-run":
        return yield* dispatched(
          threads.dispatch({
            type: "queued-run.model-selection.set",
            commandId: yield* commandId,
            threadId: target.threadId,
            runId: target.runId,
            expected,
            modelSelection: next,
          }),
        );
      case "thread": {
        const shell = yield* threads
          .getThreadShell(target.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell === null || !modelSelectionsEqual(shell.modelSelection, expected)) return CHANGED;
        return yield* dispatched(
          threads.dispatch({
            type: modelSelectionCommandType(expected.instanceId, next),
            commandId: yield* commandId,
            threadId: target.threadId,
            modelSelection: next,
          }),
        );
      }
    }
  });

  const permitted = (
    permit: ModelMigrationPermit,
    target: ModelMigrationTarget,
    change: Effect.Effect<Outcome, ModelMigrationError>,
  ) =>
    permit(target).pipe(
      Effect.flatMap((refusal) =>
        refusal === null ? change : Effect.succeed<Outcome>({ outcome: "denied", reason: refusal }),
      ),
    );

  const recordFailed = failed("Could not record the change, so nothing more was moved.");

  const applyItem = Effect.fn("ModelMigrationService.applyItem")(function* (
    migrationId: ModelMigrationId,
    item: ModelMigrationItem,
    position: number,
  ) {
    const current =
      item.target.kind === "favorite"
        ? yield* settings.getSettings.pipe(
            Effect.map(({ favorites }) => favorites ?? []),
            Effect.orElseSucceed(() => []),
          )
        : [];
    // Starred already: the old favorite just goes, and undo brings it back beside this one.
    const after = current.some(
      ({ provider, model }) => provider === item.after.instanceId && model === item.after.model,
    )
      ? null
      : item.after;
    yield* sql`
        INSERT INTO fork_model_migration_items
          (migration_id, item_key, position, title, target_json, before_json, after_json, state)
        VALUES (
          ${migrationId}, ${item.key}, ${position}, ${item.title}, ${encodeTarget(item.target)},
          ${encodeSelection(item.before)}, ${after === null ? null : encodeSelection(after)},
          'pending'
        )
      `.pipe(Effect.mapError(recordFailed));
    const outcome = yield* replace(item.target, item.before, after);
    yield* (
      outcome.outcome === "moved"
        ? sql`
              UPDATE fork_model_migration_items SET state = 'moved'
              WHERE migration_id = ${migrationId} AND item_key = ${item.key}
            `
        : sql`
              DELETE FROM fork_model_migration_items
              WHERE migration_id = ${migrationId} AND item_key = ${item.key}
            `
    ).pipe(Effect.mapError(recordFailed));
    return outcome;
  }, Effect.uninterruptible);

  const apply: ModelMigrationService["Service"]["apply"] = Effect.fn("ModelMigrationService.apply")(
    function* (input, permit = anyone) {
      const resolved = yield* resolve(input);
      const excluded = new Set(input.exclude);
      const results: Array<ModelMigrationItemResult> = [];
      const attempted = new Set<string>();
      let migrationId: ModelMigrationId | null = null;
      for (let pass = 0; pass < PASSES; pass++) {
        const { uses } = yield* collect();
        const items = matching(uses, input, resolved).filter(
          ({ key, target }) =>
            !attempted.has(key) && !excluded.has(key) && !excluded.has(target.kind),
        );
        if (items.length === 0) break;
        if (migrationId === null) {
          migrationId = ModelMigrationId.make(yield* random.uuidV4().pipe(Effect.orDie));
          yield* sql`
            INSERT INTO fork_model_migrations (migration_id, from_json, to_json, created_at)
            VALUES (
              ${migrationId}, ${encodeModel(input.from)}, ${encodeModel(input.to)},
              ${DateTime.formatIso(yield* DateTime.now)}
            )
          `.pipe(Effect.mapError(recordFailed));
        }
        for (const item of items) {
          attempted.add(item.key);
          const outcome = yield* permitted(
            permit,
            item.target,
            applyItem(migrationId, item, results.length),
          );
          results.push({ key: item.key, target: item.target, title: item.title, ...outcome });
        }
      }
      yield* Effect.annotateCurrentSpan({ "model_migration.items": results.length });
      return { migrationId, results };
    },
    oneAtATime.withPermits(1),
  );

  const undo: ModelMigrationService["Service"]["undo"] = Effect.fn("ModelMigrationService.undo")(
    function* ({ migrationId }, permit = anyone) {
      // In the order they moved: a waiting message goes back before the thread it belongs to.
      const rows = yield* sql`
        SELECT item_key AS "key", title, target_json AS "target", before_json AS "before",
          after_json AS "after"
        FROM fork_model_migration_items
        WHERE migration_id = ${migrationId}
        ORDER BY position ASC
      `.pipe(
        Effect.flatMap(Effect.forEach((row) => decodeItemRow(row))),
        Effect.mapError(failed("Could not read what that change replaced.")),
      );
      if (rows.length === 0) {
        return yield* new ModelMigrationError({ message: "There is nothing left to undo there." });
      }
      const results: Array<ModelMigrationItemResult> = [];
      for (const { key, title, target, before, after } of rows) {
        const outcome = yield* permitted(
          permit,
          target,
          Effect.gen(function* () {
            const undone = yield* replace(target, after, before);
            // An item changed since is settled too: undo never overrides a later choice.
            if (undone.outcome === "moved" || undone.outcome === "changed") {
              yield* sql`
                DELETE FROM fork_model_migration_items
                WHERE migration_id = ${migrationId} AND item_key = ${key}
              `.pipe(Effect.mapError(recordFailed));
            }
            return undone;
          }).pipe(Effect.uninterruptible),
        );
        results.push({ key, target, title, ...outcome });
      }
      return { migrationId, results };
    },
    oneAtATime.withPermits(1),
  );

  const preview: ModelMigrationService["Service"]["preview"] = Effect.fn(
    "ModelMigrationService.preview",
  )(function* (input) {
    const resolved = yield* resolve(input);
    const { uses, leftOut } = yield* collect();
    const counts = new Map<ModelMigrationLeftOut["reason"], number>();
    for (const { leftOut: reason, modelSelection } of leftOut) {
      if (reason === undefined || !isOn(modelSelection, input.from)) continue;
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    return {
      items: matching(uses, input, resolved),
      leftOut: [...counts].map(([reason, count]) => ({ reason, count })),
    };
  });

  const overview = Effect.gen(function* () {
    const { uses } = yield* collect();
    const usage = new Map<string, ModelMigrationModel & { count: number }>();
    for (const { selection } of uses) {
      const key = `${selection.instanceId}\n${selection.model}`;
      const counted = usage.get(key);
      if (counted === undefined) {
        usage.set(key, { instanceId: selection.instanceId, model: selection.model, count: 1 });
      } else {
        counted.count += 1;
      }
    }
    const recent = yield* sql`
      SELECT migration.migration_id AS "migrationId", from_json AS "from", to_json AS "to",
        created_at AS "createdAt", COUNT(*) AS "undoable"
      FROM fork_model_migrations migration
      INNER JOIN fork_model_migration_items item ON item.migration_id = migration.migration_id
      GROUP BY migration.migration_id
      ORDER BY created_at DESC
      LIMIT ${RECENT_LIMIT}
    `.pipe(
      Effect.flatMap(Effect.forEach((row) => decodeMigrationRow(row))),
      Effect.mapError(failed("Could not read the earlier changes.")),
    );
    return { usage: [...usage.values()], recent };
  }).pipe(Effect.withSpan("ModelMigrationService.overview"));

  return ModelMigrationService.of({ overview, preview, apply, undo });
});

export const layer = Layer.effect(ModelMigrationService, make);
