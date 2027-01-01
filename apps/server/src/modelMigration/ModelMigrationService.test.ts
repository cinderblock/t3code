import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelMigrationTarget } from "@t3tools/contracts/modelMigration";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { QueuedMessageId } from "@t3tools/contracts/queuedMessage";
import type { ServerProvider } from "@t3tools/contracts/server";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as ModelMigrationHandlers from "../mcp/toolkits/modelMigration/handlers.ts";
import { ModelMigrationToolkit } from "../mcp/toolkits/modelMigration/tools.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as QueuedMessages from "../queue/QueuedMessageService.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ResetTriggerPacer from "../scheduling/ResetTriggerPacer.ts";
import * as UsagePacePacer from "../scheduling/UsagePacePacer.ts";
import * as Settings from "../serverSettings.ts";
import * as ModelMigration from "./ModelMigrationService.ts";

const codex = ProviderInstanceId.make("codex");
const otherAccount = ProviderInstanceId.make("codex-work");
const from = { instanceId: codex, model: "old" };
const to = { instanceId: codex, model: "new" };
const projectId = ProjectId.make("project:migrate");
const openThread = ThreadId.make("thread:open");
const archivedThread = ThreadId.make("thread:archived");
const otherAccountThread = ThreadId.make("thread:other-account");
const deletedThread = ThreadId.make("thread:deleted");
const queuedRun = RunId.make("run:queued");
const taskId = ScheduledTaskId.make("task:paused");
const messageId = QueuedMessageId.make("message:later");

const effort = (defaultId: string) => ({
  id: "reasoningEffort",
  label: "Effort",
  type: "select" as const,
  options: ["medium", "high"].map((id) => ({
    id,
    label: id,
    ...(id === defaultId ? { isDefault: true } : {}),
  })),
});
const provider: ServerProvider = {
  instanceId: codex,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [
    {
      slug: "old",
      name: "Old",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          effort("high"),
          { id: "turbo", label: "Turbo", type: "boolean" as const },
        ],
      },
    },
    {
      slug: "new",
      name: "New",
      isCustom: false,
      capabilities: { optionDescriptors: [effort("medium")] },
    },
  ],
  slashCommands: [],
  skills: [],
};

const seed = Effect.gen(function* () {
  const at = "2026-01-01T00:00:00.000Z";
  yield* (yield* ProjectStore.ProjectStoreV2).apply({
    sequence: 1,
    eventId: EventId.make("seed:project"),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: at,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "Migrate",
      workspaceRoot: "/workspace/migrate",
      defaultModelSelection: null,
      scripts: [],
      createdAt: at,
      updatedAt: at,
    },
  });
  const now = DateTime.makeUnsafe(at);
  const thread = (
    threadId: ThreadId,
    modelSelection: ModelSelection,
    more: { readonly archivedAt?: DateTime.Utc; readonly deletedAt?: DateTime.Utc } = {},
  ): OrchestrationV2DomainEvent => ({
    id: EventId.make(`seed:${threadId}`),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      ...McpToolAccessTestkit.idleThreadProjection({
        ...McpToolAccessTestkit.liveThreadShell(threadId, {
          runtimeMode: threadId === archivedThread ? "approval-required" : "full-access",
        }),
        projectId,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
      }).thread,
      ...more,
    },
  });
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      thread(openThread, from),
      thread(archivedThread, from, { archivedAt: now }),
      thread(otherAccountThread, { instanceId: otherAccount, model: "old" }),
      thread(deletedThread, from, { deletedAt: now }),
      {
        id: EventId.make("seed:run"),
        type: "run.created",
        threadId: openThread,
        runId: queuedRun,
        occurredAt: now,
        payload: {
          id: queuedRun,
          threadId: openThread,
          ordinal: 1,
          providerInstanceId: codex,
          modelSelection: from,
          providerThreadId: null,
          userMessageId: MessageId.make("message:queued"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "queued",
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ],
  });
  yield* (yield* ScheduledTasks.ScheduledTaskService).upsert({
    id: taskId,
    title: "Paused",
    prompt: "Check",
    enabled: false,
    schedule: { type: "interval", everyMs: 60_000 },
    projectId,
    workspaceStrategy: { type: "root" },
    modelSelection: from,
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  yield* (yield* QueuedMessages.QueuedMessageService).enqueue({
    id: messageId,
    threadId: openThread,
    messageId: MessageId.make("message:later"),
    text: "Later",
    trigger: { type: "at", at: "2099-01-01T00:00:00.000Z" },
    sendContext: { runtimeMode: "full-access", interactionMode: "default", modelSelection: from },
    origin: "user",
  });
});

const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-model-migration-",
  name: "model-migration",
  adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
    McpToolkitSupport.makeScriptedProviderAdapter({
      instanceId: codex,
      driver: ProviderDriverKind.make("codex"),
      model: "old",
      cwd: process.cwd(),
      capabilities: CodexProviderCapabilities,
      turns: [],
    }),
  ]),
  settings: {
    defaultModelSelection: from,
    textGenerationModelSelection: {
      ...from,
      options: [
        { id: "reasoningEffort", value: "medium" },
        { id: "turbo", value: true },
      ],
    },
    favorites: [
      { provider: codex, model: "old" },
      { provider: codex, model: "new" },
    ],
    projectSettingsOverrides: { [projectId]: { defaultModelSelection: from } },
  },
});
const layer = ModelMigration.layer.pipe(
  Layer.provideMerge(
    QueuedMessages.layer.pipe(
      Layer.provide(UsagePacePacer.layer),
      Layer.provide(ResetTriggerPacer.layer),
      Layer.provide(DocumentText.layer),
    ),
  ),
  Layer.provide(
    Layer.effect(
      ProviderRegistry.ProviderRegistry,
      Effect.map(ProviderRegistry.ProviderRegistry, (real) =>
        ProviderRegistry.ProviderRegistry.of({ ...real, getProviders: Effect.succeed([provider]) }),
      ),
    ),
  ),
  Layer.provide(NodeCrypto.layer),
  Layer.provideMerge(layerBase),
);

/** The model each saved place is on now. */
const saved = Effect.gen(function* () {
  const settings = yield* (yield* Settings.ServerSettingsService).getSettings;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const tasks = yield* (yield* ScheduledTasks.ScheduledTaskService).list();
  const { messages } = yield* (yield* QueuedMessages.QueuedMessageService).list({});
  const model = (threadId: ThreadId) =>
    Effect.map(threads.getThreadShell(threadId), (shell) => shell?.modelSelection.model);
  return {
    default: settings.defaultModelSelection?.model,
    textGeneration: settings.textGenerationModelSelection.model,
    project: settings.projectSettingsOverrides[projectId]?.defaultModelSelection?.model,
    favorites: settings.favorites?.map((favorite) => favorite.model),
    task: tasks.tasks[0]?.modelSelection.model,
    message: messages[0]?.sendContext.modelSelection?.model,
    queuedRun: (yield* threads.getThreadRecords(openThread, ["runs"])).runs[0]?.modelSelection
      .model,
    open: yield* model(openThread),
    archived: yield* model(archivedThread),
    otherAccount: yield* model(otherAccountThread),
  };
});
const all = (model: string) => ({
  default: model,
  textGeneration: model,
  project: model,
  task: model,
  message: model,
  queuedRun: model,
  open: model,
  archived: model,
  otherAccount: "old",
});

it.layer(layer)("ModelMigrationService", (it) => {
  it.effect(
    "moves every place a model is saved, and puts back only what is still as it left it",
    () =>
      Effect.gen(function* () {
        yield* seed;
        const migrations = yield* ModelMigration.ModelMigrationService;
        const settings = yield* Settings.ServerSettingsService;
        const before = yield* saved;
        assert.deepStrictEqual(before, { ...all("old"), favorites: ["old", "new"] });

        const preview = yield* migrations.preview({ from, to });
        assert.deepStrictEqual(preview.leftOut, [{ reason: "deleted", count: 1 }]);
        assert.deepStrictEqual(yield* saved, before);
        const textGeneration = preview.items.find(
          ({ key }) => key === "setting:textGenerationModelSelection",
        );
        assert.deepStrictEqual(textGeneration?.after.options, [
          { id: "reasoningEffort", value: "medium" },
        ]);
        assert.deepStrictEqual(textGeneration?.optionChanges, [
          { id: "turbo", label: "Turbo", change: "dropped", from: true, to: null },
        ]);
        // Nobody picked an effort here, so the move saves the one it has been running at.
        assert.deepStrictEqual(
          preview.items.find(({ key }) => key === `thread:${openThread}`)?.after.options,
          [{ id: "reasoningEffort", value: "high" }],
        );

        const applied = yield* migrations.apply({ from, to });
        assert.deepStrictEqual(
          applied.results.filter(({ outcome }) => outcome !== "moved"),
          [],
        );
        assert.lengthOf(applied.results, preview.items.length);
        assert.deepStrictEqual(yield* saved, { ...all("new"), favorites: ["new"] });
        assert.deepStrictEqual((yield* settings.getSettings).textGenerationModelSelection.options, [
          { id: "reasoningEffort", value: "medium" },
        ]);
        assert.deepStrictEqual((yield* migrations.preview({ from, to })).items, []);

        const chosenSince = { instanceId: codex, model: "newer" };
        yield* settings.updateSettings({ defaultModelSelection: chosenSince });
        const { migrationId } = applied;
        assert.isNotNull(migrationId);
        if (migrationId === null) return;
        const undone = yield* migrations.undo({ migrationId });
        assert.deepStrictEqual(
          undone.results.filter(({ outcome }) => outcome !== "moved").map(({ key }) => key),
          ["setting:defaultModelSelection"],
        );
        assert.deepStrictEqual(yield* saved, {
          ...all("old"),
          default: "newer",
          favorites: ["new", "old"],
        });
        assert.deepStrictEqual((yield* migrations.overview).recent, []);
      }),
  );
});

it.layer(layer)("ModelMigrationService exclusions", (it) => {
  it.effect("leaves excluded and refused places alone, and a later run picks them up", () =>
    Effect.gen(function* () {
      yield* seed;
      const migrations = yield* ModelMigration.ModelMigrationService;
      const first = yield* migrations.apply(
        { from, to, exclude: ["setting", "favorite", "project-setting", `thread:${openThread}`] },
        (target: ModelMigrationTarget) =>
          Effect.succeed(target.kind === "scheduled-task" ? "Not yours." : null),
      );
      assert.deepStrictEqual(
        first.results.map(({ key, outcome }) => [key, outcome]),
        [
          [`scheduled-task:${taskId}`, "denied"],
          [`send-later:${messageId}`, "moved"],
          [`queued-run:${queuedRun}`, "moved"],
          [`thread:${archivedThread}`, "moved"],
        ],
      );
      assert.deepInclude(yield* saved, { default: "old", task: "old", open: "old" });

      yield* migrations.apply({ from, to });
      assert.deepStrictEqual(yield* saved, { ...all("new"), favorites: ["new"] });
    }),
  );
});

it.layer(
  McpToolAccess.HandlersLayer.layer(ModelMigrationHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("env-local"),
        requestNamespace: "client:supervised",
        thread: undefined,
        client: { sessionId: "supervised", label: "Client", access: "approval-required" },
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
    ),
    Layer.provideMerge(layer),
  ),
)("t3_model_migrate", (it) => {
  it.effect("moves for a supervised caller only what that caller could change one by one", () =>
    Effect.gen(function* () {
      yield* seed;
      const toolkit = yield* ModelMigrationToolkit;
      const applied = yield* toolkit
        .handle("t3_model_migrate", { action: "apply", from, to })
        .pipe(Stream.unwrap, Stream.runCollect);
      const result = applied.at(-1)?.result;
      assert.isTrue(result !== undefined && "environments" in result);
      if (result === undefined || !("environments" in result)) return;
      const [environment] = result.environments;
      assert.deepStrictEqual(environment?.moved, [{ kind: "thread", count: 1 }]);
      assert.isTrue(environment?.notMoved?.every(({ outcome }) => outcome === "denied"));
      assert.deepStrictEqual(yield* saved, {
        ...all("old"),
        archived: "new",
        favorites: ["old", "new"],
      });
    }),
  );
});
