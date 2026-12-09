import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

/**
 * Fork migration 11 — time a client had a thread in front of its user, for time tracking.
 * A client names its own intervals, so ids are unique per session.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_activity_intervals (
      session_id TEXT NOT NULL,
      id TEXT NOT NULL,
      session_label TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (session_id, id)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_fork_activity_intervals_ended
    ON fork_activity_intervals(ended_at)
  `;
  // Activity reads join sent queued messages by message id to find when they were typed.
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_fork_queued_messages_message
    ON fork_queued_messages(message_id)
  `;
});
