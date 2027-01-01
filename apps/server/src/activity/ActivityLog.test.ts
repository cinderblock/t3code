import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { runForkMigrations } from "../persistence/ForkMigrations.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ActivityLog from "./ActivityLog.ts";

const withActivityLog = <A, E>(
  recordActiveTime: boolean,
  effect: Effect.Effect<A, E, ActivityLog.ActivityLog | SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    yield* runMigrations();
    yield* runForkMigrations();
    yield* seed;
    return yield* effect;
  }).pipe(
    Effect.provide(
      ActivityLog.layer.pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
        Layer.provide(ServerSettings.layerTest({ recordActiveTime })),
      ),
    ),
  );

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES ('project-1', 'Client', 'C:/work/client', '[]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, payload_json, provider_instance_id
    )
    VALUES (
      'thread-1', 'project-1', 'Work', 'codex', 'full-access', 'default',
      '2026-12-08T17:00:00.000Z', '2026-12-08T20:00:00.000Z', '{"worktreePath":null}', 'codex'
    )
  `;
  const message = (
    id: string,
    createdAt: string,
    payload: string,
    runId: string | null = "run-1",
  ) => sql`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    )
    VALUES (${id}, 'thread-1', ${runId}, NULL, 'user', 0, ${createdAt}, ${createdAt}, ${payload})
  `;
  yield* message(
    "typed",
    "2026-12-08T18:00:00.000Z",
    '{"createdBy":"user","creationSource":"web","text":"a"}',
  );
  yield* message(
    "phone",
    "2026-12-08T18:05:00.000Z",
    '{"createdBy":"user","creationSource":"mobile","text":"b"}',
  );
  yield* message(
    "scheduled",
    "2026-12-08T18:10:00.000Z",
    '{"createdBy":"agent","creationSource":"mcp","scheduledTaskId":"scheduled-task:1","text":"c"}',
  );
  yield* message(
    "delegated",
    "2026-12-08T18:15:00.000Z",
    '{"createdBy":"agent","creationSource":"mcp","senderThreadId":"thread-2","text":"d"}',
  );
  yield* message(
    "imported",
    "2026-12-08T18:20:00.000Z",
    '{"createdBy":"user","creationSource":"server","text":"e"}',
    null,
  );
  // Typed the evening before, sent by the queue in the morning.
  yield* message(
    "queued",
    "2026-12-08T19:00:00.000Z",
    '{"createdBy":"user","creationSource":"server","text":"f"}',
  );
  yield* sql`
    INSERT INTO fork_queued_messages (
      id, thread_id, message_id, text, trigger_json, send_context_json, status, origin,
      created_at, updated_at, sent_at
    )
    VALUES (
      'queue-1', 'thread-1', 'queued', 'f', '{}', '{}', 'sent', 'user',
      '2026-12-07T23:00:00.000Z', '2026-12-08T19:00:00.000Z', '2026-12-08T19:00:00.000Z'
    )
  `;
  // Two typed the evening before, sent as one turn.
  yield* message(
    "combined",
    "2026-12-08T19:30:00.000Z",
    '{"createdBy":"user","creationSource":"server","text":"g"}',
  );
  yield* sql`
    INSERT INTO fork_queued_messages (
      id, thread_id, message_id, text, trigger_json, send_context_json, status, origin,
      created_at, updated_at, sent_at, sent_message_id
    )
    VALUES
      ('queue-2', 'thread-1', 'combined-1', 'g', '{}', '{}', 'sent', 'user',
       '2026-12-07T23:10:00.000Z', '2026-12-08T19:30:00.000Z', '2026-12-08T19:30:00.000Z', 'combined'),
      ('queue-3', 'thread-1', 'combined-2', 'g', '{}', '{}', 'sent', 'user',
       '2026-12-07T23:20:00.000Z', '2026-12-08T19:30:00.000Z', '2026-12-08T19:30:00.000Z', 'combined')
  `;
});

it.effect("counts only what the user typed, at the time they typed it", () =>
  withActivityLog(
    false,
    Effect.gen(function* () {
      const activity = yield* ActivityLog.ActivityLog;
      const { typed } = yield* activity.read({
        since: "2026-12-07T08:00:00.000Z",
        until: "2026-12-09T08:00:00.000Z",
      });
      assert.deepStrictEqual(
        typed.map((message) => [message.messageId, message.typedAt, message.cwd]),
        [
          ["queued", "2026-12-07T23:00:00.000Z", "C:/work/client"],
          ["combined-1", "2026-12-07T23:10:00.000Z", "C:/work/client"],
          ["combined-2", "2026-12-07T23:20:00.000Z", "C:/work/client"],
          ["typed", "2026-12-08T18:00:00.000Z", "C:/work/client"],
          ["phone", "2026-12-08T18:05:00.000Z", "C:/work/client"],
        ],
      );
      const nextDay = yield* activity.read({
        since: "2026-12-08T08:00:00.000Z",
        until: "2026-12-09T08:00:00.000Z",
      });
      assert.deepStrictEqual(
        nextDay.typed.map((message) => message.messageId),
        ["typed", "phone"],
      );
    }),
  ),
);

it.effect("records intervals only while the setting is on, and extends them by id", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(
      DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-08T20:00:00.000Z")),
    );
    const recorder = { sessionId: "session-1", sessionLabel: "Desktop" };
    const interval = {
      id: "interval-1",
      threadId: ThreadId.make("thread-1"),
      startedAt: "2026-12-08T18:00:00.000Z",
      endedAt: "2026-12-08T18:05:00.000Z",
    };
    const off = yield* withActivityLog(
      false,
      ActivityLog.ActivityLog.pipe(
        Effect.flatMap((activity) => activity.record(recorder, [interval])),
      ),
    );
    assert.strictEqual(off.recorded, 0);

    const intervals = yield* withActivityLog(
      true,
      Effect.gen(function* () {
        const activity = yield* ActivityLog.ActivityLog;
        yield* activity.record(recorder, [
          interval,
          { ...interval, id: "unknown", threadId: ThreadId.make("thread-gone") },
        ]);
        // A later checkpoint of the same interval, and an end in the future cut to now.
        yield* activity.record(recorder, [{ ...interval, endedAt: "2026-12-08T23:00:00.000Z" }]);
        return (yield* activity.read({
          since: "2026-12-08T08:00:00.000Z",
          until: "2026-12-09T08:00:00.000Z",
        })).intervals;
      }),
    );
    assert.deepStrictEqual(
      intervals.map((row) => [row.id, row.startedAt, row.endedAt, row.cwd, row.sessionLabel]),
      [
        [
          "interval-1",
          "2026-12-08T18:00:00.000Z",
          "2026-12-08T20:00:00.000Z",
          "C:/work/client",
          "Desktop",
        ],
      ],
    );
  }),
);
