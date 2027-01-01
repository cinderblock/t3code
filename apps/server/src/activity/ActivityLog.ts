import {
  ACTIVITY_READ_MAX_DAYS,
  ActivityInterval,
  ActivityRecordError,
  ActivityTypedMessage,
  type ActivityIntervalReport,
  type ActivityReadResult,
  type ActivityRecordResult,
} from "@t3tools/contracts/activity";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import * as Settings from "../serverSettings.ts";

/** A queued message waits at most a week for its window, so its send can trail its typing by that. */
const QUEUED_SEND_LAG_DAYS = 8;
/** Longer than any one sitting; a longer interval is a client bug, not time worked. */
const MAX_INTERVAL_HOURS = 12;

/** The asked range is not one a read accepts. */
export class ActivityRangeError extends Schema.TaggedError<ActivityRangeError>()(
  "ActivityRangeError",
  { message: Schema.String },
) {}

export class ActivityReadError extends Schema.TaggedError<ActivityReadError>()(
  "ActivityReadError",
  { message: Schema.String, cause: Schema.Defect() },
) {}

export interface ActivityRange {
  readonly since: string;
  readonly until: string;
}

export interface ActivityRecorder {
  readonly sessionId: string;
  readonly sessionLabel: string;
}

/**
 * When the user was at work here, for time tracking: the messages they typed into threads, and
 * the time their clients had a thread in front of them while "Record active time" is on.
 */
export class ActivityLog extends Context.Service<
  ActivityLog,
  {
    readonly read: (
      range: ActivityRange,
    ) => Effect.Effect<ActivityReadResult, ActivityRangeError | ActivityReadError>;
    readonly record: (
      recorder: ActivityRecorder,
      intervals: ReadonlyArray<ActivityIntervalReport>,
    ) => Effect.Effect<ActivityRecordResult, ActivityRecordError>;
  }
>()("t3/activity/ActivityLog") {}

const parseInstant = (value: string) =>
  Option.map(DateTime.make(value), (instant) => DateTime.toUtc(instant));

const resolveRange = Effect.fn("ActivityLog.resolveRange")(function* (range: ActivityRange) {
  const since = parseInstant(range.since);
  const until = parseInstant(range.until);
  if (Option.isNone(since))
    return yield* new ActivityRangeError({ message: "`since` is not an ISO time." });
  if (Option.isNone(until))
    return yield* new ActivityRangeError({ message: "`until` is not an ISO time." });
  if (!DateTime.isLessThan(since.value, until.value)) {
    return yield* new ActivityRangeError({ message: "`until` must be after `since`." });
  }
  if (
    DateTime.isGreaterThan(until.value, DateTime.add(since.value, { days: ACTIVITY_READ_MAX_DAYS }))
  ) {
    return yield* new ActivityRangeError({
      message: `A read covers at most ${ACTIVITY_READ_MAX_DAYS} days.`,
    });
  }
  // Stored times are UTC ISO strings, so bounds in the same form compare as text.
  return {
    since: DateTime.formatIso(since.value),
    until: DateTime.formatIso(until.value),
    sentUntil: DateTime.formatIso(DateTime.add(until.value, { days: QUEUED_SEND_LAG_DAYS })),
  };
});

/** An interval in stored form, or why it can't be stored. Ends past `now` are cut to `now`. */
const normalizeInterval = (
  report: ActivityIntervalReport,
  now: DateTime.Utc,
): { readonly startedAt: string; readonly endedAt: string } | string => {
  const started = parseInstant(report.startedAt);
  const ended = parseInstant(report.endedAt);
  if (Option.isNone(started) || Option.isNone(ended)) return "Interval times must be ISO times.";
  const end = DateTime.min(ended.value, now);
  if (!DateTime.isLessThan(started.value, end)) return "An interval must end after it starts.";
  if (DateTime.isGreaterThan(end, DateTime.add(started.value, { hours: MAX_INTERVAL_HOURS }))) {
    return `An interval may last at most ${MAX_INTERVAL_HOURS} hours.`;
  }
  return { startedAt: DateTime.formatIso(started.value), endedAt: DateTime.formatIso(end) };
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* Settings.ServerSettingsService;

  const Bounds = Schema.Struct({
    since: Schema.String,
    until: Schema.String,
    sentUntil: Schema.String,
  });

  // A person typed it: created by the user in a client, or sent later by the server for them
  // (a queued message, or an answer to an agent's question). Imported history has no run or
  // node, and agent, scheduled and delegated prompts are created by the agent.
  const typedRows = SqlSchema.findAll({
    Request: Bounds,
    Result: ActivityTypedMessage,
    execute: ({ since, until, sentUntil }) => sql`
      SELECT
        COALESCE(q.message_id, m.message_id) AS "messageId",
        m.thread_id AS "threadId",
        t.project_id AS "projectId",
        COALESCE(json_extract(t.payload_json, '$.worktreePath'), p.workspace_root) AS "cwd",
        COALESCE(r.provider_instance_id, t.provider_instance_id) AS "providerInstanceId",
        json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') AS "nativeSessionId",
        json_extract(m.payload_json, '$.creationSource') AS "creationSource",
        COALESCE(q.created_at, m.created_at) AS "typedAt",
        m.created_at AS "sentAt"
      FROM orchestration_v2_projection_threads t
      CROSS JOIN orchestration_v2_projection_messages m
        ON m.thread_id = t.thread_id
        AND m.created_at >= ${since}
        AND m.created_at < ${sentUntil}
      LEFT JOIN fork_queued_messages q
        ON (q.message_id = m.message_id OR q.sent_message_id = m.message_id)
        AND q.origin = 'user'
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
      LEFT JOIN orchestration_v2_projection_provider_threads pt
        ON pt.provider_thread_id = r.provider_thread_id
      WHERE t.updated_at >= ${since}
        AND m.role = 'user'
        AND json_extract(m.payload_json, '$.createdBy') = 'user'
        AND (
          json_extract(m.payload_json, '$.creationSource') IN ('web', 'mobile')
          OR (
            json_extract(m.payload_json, '$.creationSource') = 'server'
            AND (m.run_id IS NOT NULL OR m.node_id IS NOT NULL)
          )
        )
        AND COALESCE(q.created_at, m.created_at) >= ${since}
        AND COALESCE(q.created_at, m.created_at) < ${until}
      ORDER BY "typedAt", "messageId"
    `,
  });

  // Intervals last at most MAX_INTERVAL_HOURS, so an end past `since` bounds the scan.
  const intervalRows = SqlSchema.findAll({
    Request: Bounds,
    Result: ActivityInterval,
    execute: ({ since, until }) => sql`
      SELECT
        a.id AS "id",
        a.thread_id AS "threadId",
        t.project_id AS "projectId",
        COALESCE(json_extract(t.payload_json, '$.worktreePath'), p.workspace_root) AS "cwd",
        json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') AS "nativeSessionId",
        a.session_id AS "sessionId",
        a.session_label AS "sessionLabel",
        a.started_at AS "startedAt",
        a.ended_at AS "endedAt"
      FROM fork_activity_intervals a
      LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = a.thread_id
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      LEFT JOIN orchestration_v2_projection_provider_threads pt
        ON pt.provider_thread_id = t.active_provider_thread_id
      WHERE a.ended_at > ${since} AND a.started_at < ${until}
      ORDER BY a.started_at, a.session_id, a.id
    `,
  });

  const knownThreads = (threadIds: ReadonlyArray<string>) =>
    sql<{ readonly threadId: string }>`
      SELECT thread_id AS "threadId" FROM orchestration_v2_projection_threads
      WHERE ${sql.in("thread_id", threadIds)}
    `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.threadId))));

  return ActivityLog.of({
    read: Effect.fn("ActivityLog.read")(function* (range) {
      const bounds = yield* resolveRange(range);
      const failed = (cause: unknown) =>
        new ActivityReadError({ message: "Could not read activity.", cause });
      const typed = yield* typedRows(bounds).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(failed),
      );
      const intervals = yield* intervalRows(bounds).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(failed),
      );
      return { typed, intervals };
    }),

    record: Effect.fn("ActivityLog.record")(function* (recorder, reports) {
      const failed = (cause: unknown) =>
        new ActivityRecordError({ message: `Could not record activity: ${String(cause)}` });
      const enabled = yield* settings.getSettings.pipe(
        Effect.map((value) => value.recordActiveTime),
        Effect.mapError(failed),
      );
      if (!enabled || reports.length === 0) return { recorded: 0 };
      const now = yield* DateTime.now;
      const rows = [];
      for (const report of reports) {
        const normalized = normalizeInterval(report, now);
        if (typeof normalized === "string")
          return yield* new ActivityRecordError({ message: normalized });
        rows.push({ ...report, ...normalized });
      }
      // A thread deleted while it was open is no longer here to attribute time to.
      const known = yield* knownThreads(rows.map((row) => row.threadId)).pipe(
        Effect.mapError(failed),
      );
      const kept = rows.filter((row) => known.has(row.threadId));
      const recordedAt = DateTime.formatIso(now);
      yield* sql
        .withTransaction(
          Effect.forEach(
            kept,
            (row) => sql`
              INSERT INTO fork_activity_intervals (
                session_id, id, session_label, thread_id, started_at, ended_at, recorded_at
              )
              VALUES (
                ${recorder.sessionId}, ${row.id}, ${recorder.sessionLabel}, ${row.threadId},
                ${row.startedAt}, ${row.endedAt}, ${recordedAt}
              )
              ON CONFLICT (session_id, id) DO UPDATE SET
                ended_at = MAX(ended_at, excluded.ended_at),
                recorded_at = excluded.recorded_at
            `,
            { discard: true },
          ),
        )
        .pipe(Effect.mapError(failed));
      return { recorded: kept.length };
    }),
  });
});

export const layer = Layer.effect(ActivityLog, make);
