import {
  ModelMigrationKind,
  type ModelMigrationOptionChange,
  type ModelMigrationPreviewInput,
  type ModelMigrationResult,
  type ModelMigrationTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Tool } from "effect/ai";

import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ModelMigration from "../../../modelMigration/ModelMigrationService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import { resolveInteractionMode, resolveRuntimeMode } from "../../delegatedTaskModes.ts";
import { assertFullAccessNamingLink, assertNotLinked, assertSameLink } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertTargetWithinLimits,
  type Caller,
  loadCaller,
  unavailable,
} from "../../threadAccess.ts";
import { type ModelMigrateEnvironment, ModelMigrationToolkit } from "./tools.ts";

type Input = Omit<
  Tool.Parameters<(typeof ModelMigrationToolkit.tools)["t3_model_migrate"]>,
  "environmentId"
>;

const invalid = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid({ message: `This action needs \`${name}\`.` }))
    : Effect.succeed(value);

const models = Effect.fn("ModelMigrationToolkit.models")(function* (
  input: Input,
): Effect.fn.Return<ModelMigrationPreviewInput, OrchestratorMcpFailure> {
  return { from: yield* required(input.from, "from"), to: yield* required(input.to, "to") };
});

const countByKind = (targets: ReadonlyArray<{ readonly target: ModelMigrationTarget }>) =>
  ModelMigrationKind.literals.flatMap((kind) => {
    const count = targets.filter(({ target }) => target.kind === kind).length;
    return count === 0 ? [] : [{ kind, count }];
  });

function countOptionChanges(
  items: ReadonlyArray<{ readonly optionChanges: ReadonlyArray<ModelMigrationOptionChange> }>,
) {
  const counted = new Map<string, ModelMigrationOptionChange & { count: number }>();
  for (const change of items.flatMap(({ optionChanges }) => optionChanges)) {
    const key = [change.id, change.change, change.from, change.to].join("\n");
    const seen = counted.get(key);
    if (seen === undefined) counted.set(key, { ...change, count: 1 });
    else seen.count += 1;
  }
  return [...counted.values()];
}

const outcome = ({ migrationId, results }: ModelMigrationResult) => ({
  ...(migrationId === null ? {} : { migrationId }),
  moved: countByKind(results.filter((result) => result.outcome === "moved")),
  notMoved: results
    .filter((result) => result.outcome !== "moved")
    .map(({ target: _target, ...result }) => result),
});

const settingsChange = "change projects or environment settings";

/** Each item is held to the rule of the tool that changes one of its kind by itself. */
const permitFor = (
  caller: Caller,
  tasks: ScheduledTasks.ScheduledTaskService["Service"],
): ModelMigration.ModelMigrationPermit => {
  const thread = Effect.fn("ModelMigrationToolkit.permitThread")(function* (
    threadId: Parameters<Caller["threads"]["getThreadShell"]>[0],
  ) {
    const shell = yield* caller.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    if (shell === null) return;
    yield* assertTargetWithinLimits(caller.limits, shell, caller.scope.client);
    yield* assertSameLink(caller, shell);
  });
  const check = Effect.fn("ModelMigrationToolkit.permit")(function* (target: ModelMigrationTarget) {
    switch (target.kind) {
      case "setting":
      case "project-setting":
      case "favorite":
        yield* assertNotLinked(caller, settingsChange);
        return yield* assertFullAccessNamingLink(
          caller,
          "Changing this needs a full-access caller.",
          settingsChange,
        );
      case "scheduled-task": {
        yield* assertNotLinked(caller, "change this environment's scheduled tasks");
        const task = yield* tasks.find(target.taskId).pipe(Effect.mapError(unavailable));
        if (task === null) return;
        yield* resolveRuntimeMode(caller.limits.runtimeMode, task.runtimeMode);
        yield* resolveInteractionMode(caller.limits.interactionMode, task.interactionMode);
        return task.threadId === null ? undefined : yield* thread(task.threadId);
      }
      case "send-later":
      case "queued-run":
      case "thread":
        return yield* thread(target.threadId);
    }
  });
  return (target) =>
    check(target).pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(error.message)),
    );
};

const here = Effect.gen(function* () {
  const environment = yield* Environment.ServerEnvironment;
  const { environmentId, label } = yield* environment.getDescriptor;
  return { environmentId, label };
});

const read = Effect.fn("ModelMigrationToolkit.read")(function* (input: Input) {
  const migrations = yield* ModelMigration.ModelMigrationService;
  if (input.action === "list") {
    return { ...(yield* here), ...(yield* migrations.overview.pipe(Effect.mapError(invalid))) };
  }
  const { items, leftOut } = yield* migrations
    .preview(yield* models(input))
    .pipe(Effect.mapError(invalid));
  return {
    ...(yield* here),
    matches: countByKind(items),
    optionChanges: countOptionChanges(items),
    leftOut,
    ...(input.details === true ? { items } : {}),
  };
});

const write = Effect.fn("ModelMigrationToolkit.write")(function* (input: Input) {
  const migrations = yield* ModelMigration.ModelMigrationService;
  const permit = permitFor(yield* loadCaller(), yield* ScheduledTasks.ScheduledTaskService);
  const result =
    input.action === "undo"
      ? migrations.undo({ migrationId: yield* required(input.migrationId, "migrationId") }, permit)
      : migrations.apply(
          {
            ...(yield* models(input)),
            ...(input.exclude === undefined ? {} : { exclude: input.exclude }),
          },
          permit,
        );
  return { ...(yield* here), ...outcome(yield* result.pipe(Effect.mapError(invalid))) };
});

/** Runs the call here, then in every linked environment. One that fails doesn't stop the rest. */
const everywhere = Effect.fn("ModelMigrationToolkit.everywhere")(function* <R>(
  input: Input,
  run: Effect.Effect<ModelMigrateEnvironment, OrchestratorMcpFailure, R>,
) {
  if (input.everywhere !== true) return { environments: [yield* run] };
  if (input.action === "undo") {
    return yield* invalid({
      message: "Undo one environment at a time: each has its own `migrationId`.",
    });
  }
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.client?.linked === true) {
    return yield* invalid({
      message: "`everywhere` starts where you run. Omit `environmentId`.",
    });
  }
  if (scope.linkedEnvironments === false) return yield* PeerForwarding.linkedEnvironmentsOff;
  const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  if (Option.isNone(forwarding)) return yield* unavailable();
  const local = yield* run.pipe(
    Effect.catch((error) => Effect.map(here, (named) => ({ ...named, error: error.message }))),
  );
  const { links } = yield* forwarding.value.links(scope);
  const { everywhere: _everywhere, ...forwarded } = input;
  const linked = yield* Effect.forEach(
    links,
    ({ environmentId, label, status }) => {
      const refused = (error: string) => [{ environmentId, label, error }];
      return status === "reachable"
        ? forwarding.value
            .call(scope, ModelMigrationToolkit.tools.t3_model_migrate, environmentId, {
              ...forwarded,
              environmentId,
            })
            .pipe(
              Effect.map(({ environments }): ReadonlyArray<ModelMigrateEnvironment> =>
                environments.map((environment) => ({ ...environment, label })),
              ),
              Effect.catch((error) => Effect.succeed(refused(error.message))),
            )
        : Effect.succeed(refused(`This environment is ${status}, so nothing changed there.`));
    },
    { concurrency: 4 },
  );
  return { environments: [local, ...linked.flat()] };
});

export const layer = McpToolAccess.toLayer(ModelMigrationToolkit, {
  t3_model_migrate: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "preview",
    McpToolAccess.readsHistory((input) => everywhere(input, read(input))),
    // The threads are only known once it runs, so each is checked as its turn comes.
    McpToolAccess.writesThreads(
      () => [],
      (input) => everywhere(input, write(input)),
    ),
  ),
});
