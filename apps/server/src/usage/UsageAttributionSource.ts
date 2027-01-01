import { ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { UsageAttribution, UsageAttributionBucket } from "@t3tools/contracts/usage";
import type { UsageRecord } from "@t3tools/provider-core/server/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type { RecordAttribution } from "./usageAggregation.ts";

export class UsageAttributionReadError extends Schema.TaggedError<UsageAttributionReadError>()(
  "UsageAttributionReadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read which projects and scheduled tasks ran each session.";
  }
}

export interface UsageAttributionIndex {
  readonly attribute: (record: UsageRecord, sessionId?: string) => RecordAttribution;
  /** Names for the projects and tasks the buckets reference. */
  readonly labels: (
    buckets: readonly UsageAttributionBucket[],
  ) => Omit<UsageAttribution, "buckets">;
}

export class UsageAttributionSource extends Context.Service<
  UsageAttributionSource,
  { readonly load: Effect.Effect<UsageAttributionIndex, UsageAttributionReadError> }
>()("t3/usage/UsageAttributionSource") {}

interface ProjectEntry {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly root: string;
  readonly deleted: boolean;
}

interface TaskWindow {
  readonly startMs: number;
  /** Infinity while the run is still going. */
  readonly endMs: number;
  readonly taskId: ScheduledTaskId;
}

const epochMs = (iso: string | null): number | null =>
  iso === null
    ? null
    : Option.match(DateTime.make(iso), {
        onNone: () => null,
        onSome: DateTime.toEpochMillis,
      });

export interface UsageAttributionRows {
  readonly sessions: readonly { readonly native_id: string; readonly thread_id: string }[];
  readonly threads: readonly { readonly thread_id: string; readonly project_id: string }[];
  readonly projects: readonly {
    readonly project_id: string;
    readonly title: string;
    readonly workspace_root: string;
    readonly deleted_at: string | null;
  }[];
  readonly scheduledRuns: readonly {
    readonly thread_id: string;
    readonly requested_at: string;
    readonly completed_at: string | null;
    readonly task_id: string | null;
  }[];
  readonly tasks: readonly {
    readonly task_id: string;
    readonly title: string;
    readonly project_id: string;
  }[];
}

/** Pure so tests can build an index from rows without a database. */
export function makeUsageAttributionIndex(
  rows: UsageAttributionRows,
  platform: NodeJS.Platform,
): UsageAttributionIndex {
  const normalizePath = (path: string) => {
    const slashed = path.replaceAll("\\", "/").replace(/\/+$/, "");
    return platform === "win32" || platform === "darwin" ? slashed.toLowerCase() : slashed;
  };

  const threadBySession = new Map(rows.sessions.map((row) => [row.native_id, row.thread_id]));
  const projectByThread = new Map(
    rows.threads.map((row) => [row.thread_id, ProjectId.make(row.project_id)]),
  );
  const projects = new Map<string, ProjectEntry>(
    rows.projects.map((row) => [
      row.project_id,
      {
        id: ProjectId.make(row.project_id),
        title: row.title,
        workspaceRoot: row.workspace_root,
        root: normalizePath(row.workspace_root),
        deleted: row.deleted_at !== null,
      },
    ]),
  );
  // Longest root wins so a nested project beats its parent; live projects beat deleted ones.
  const byRoot = [...projects.values()]
    .filter((project) => project.root.length > 0)
    .sort((a, b) => b.root.length - a.root.length || Number(a.deleted) - Number(b.deleted));

  const windowsByThread = new Map<string, TaskWindow[]>();
  for (const run of rows.scheduledRuns) {
    const startMs = epochMs(run.requested_at);
    if (run.task_id === null || startMs === null) continue;
    const windows = windowsByThread.get(run.thread_id) ?? [];
    windows.push({
      startMs,
      endMs: epochMs(run.completed_at) ?? Number.POSITIVE_INFINITY,
      taskId: ScheduledTaskId.make(run.task_id),
    });
    windowsByThread.set(run.thread_id, windows);
  }

  const projectForCwd = new Map<string, ProjectId | null>();
  const lookupCwd = (cwd: string): ProjectId | null => {
    const cached = projectForCwd.get(cwd);
    if (cached !== undefined) return cached;
    const path = normalizePath(cwd);
    const match =
      byRoot.find((project) => path === project.root || path.startsWith(`${project.root}/`))?.id ??
      null;
    projectForCwd.set(cwd, match);
    return match;
  };

  const attribute = (
    record: UsageRecord,
    sessionId: string = record.sessionId,
  ): RecordAttribution => {
    const threadId = threadBySession.get(sessionId);
    const threadProject = threadId === undefined ? undefined : projectByThread.get(threadId);
    if (threadId !== undefined && threadProject !== undefined) {
      const taskId = windowsByThread
        .get(threadId)
        ?.find(
          (window) => record.timestampMs >= window.startMs && record.timestampMs <= window.endMs,
        )?.taskId;
      return taskId === undefined
        ? { projectId: threadProject }
        : { projectId: threadProject, scheduledTaskId: taskId };
    }
    if (record.cwd === undefined) return {};
    const projectId = lookupCwd(record.cwd);
    return projectId === null ? { cwd: record.cwd } : { projectId };
  };

  const tasks = new Map(rows.tasks.map((row) => [row.task_id, row]));
  const labels = (buckets: readonly UsageAttributionBucket[]) => {
    const taskIds = new Set<string>();
    const projectIds = new Set<string>();
    for (const bucket of buckets) {
      if (bucket.projectId !== undefined) projectIds.add(bucket.projectId);
      if (bucket.scheduledTaskId !== undefined) taskIds.add(bucket.scheduledTaskId);
    }
    const scheduledTasks = [...taskIds].flatMap((id) => {
      const task = tasks.get(id);
      if (task === undefined) return [];
      projectIds.add(task.project_id);
      return [
        {
          id: ScheduledTaskId.make(task.task_id),
          title: task.title,
          projectId: ProjectId.make(task.project_id),
        },
      ];
    });
    return {
      projects: [...projectIds].flatMap((id) => {
        const project = projects.get(id);
        return project === undefined
          ? []
          : [
              {
                id: project.id,
                title: project.title,
                workspaceRoot: project.workspaceRoot,
                ...(project.deleted ? { deleted: true as const } : {}),
              },
            ];
      }),
      scheduledTasks,
    };
  };

  return { attribute, labels };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const read = <A extends object>(query: Effect.Effect<ReadonlyArray<A>, SqlError.SqlError>) =>
    query.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => new UsageAttributionReadError({ cause })),
    );

  const load = Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    const [sessions, threads, projects, scheduledRuns, tasks] = yield* Effect.all([
      read(sql<{ readonly native_id: string; readonly thread_id: string }>`
        SELECT json_extract(payload_json, '$.nativeThreadRef.nativeId') AS native_id, thread_id
        FROM orchestration_v2_projection_provider_threads
        WHERE thread_id IS NOT NULL
          AND json_extract(payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
      `),
      read(sql<{ readonly thread_id: string; readonly project_id: string }>`
        SELECT thread_id, project_id FROM orchestration_v2_projection_threads
      `),
      read(sql<UsageAttributionRows["projects"][number]>`
        SELECT project_id, title, workspace_root, deleted_at FROM projection_projects
      `),
      // Scheduled prompts are the only messages with this id prefix; the range scans the key.
      read(sql<UsageAttributionRows["scheduledRuns"][number]>`
        SELECT run.thread_id, run.requested_at, run.completed_at,
          json_extract(message.payload_json, '$.scheduledTaskId') AS task_id
        FROM orchestration_v2_projection_messages AS message
        JOIN orchestration_v2_projection_runs AS run ON run.run_id = message.run_id
        WHERE message.message_id >= 'scheduled-task-message:'
          AND message.message_id < 'scheduled-task-message;'
      `),
      read(sql<UsageAttributionRows["tasks"][number]>`
        SELECT task_id, title, project_id FROM scheduled_tasks
      `),
    ]);
    return makeUsageAttributionIndex(
      { sessions, threads, projects, scheduledRuns, tasks },
      platform,
    );
  }).pipe(Effect.withSpan("UsageAttributionSource.load"));

  return UsageAttributionSource.of({ load });
});

export const layer = Layer.effect(UsageAttributionSource, make);
