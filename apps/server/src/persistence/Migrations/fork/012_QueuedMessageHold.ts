import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

/**
 * Fork migration 12 — a due message says since when usage pace has held it, and one sent as part
 * of a combined turn names the message that turn carries.
 *
 * NULL means not held, and sent under its own `message_id`.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE fork_queued_messages ADD COLUMN pace_held_since TEXT`;
  yield* sql`ALTER TABLE fork_queued_messages ADD COLUMN sent_message_id TEXT`;
  // Activity reads join on this as they do on `message_id`.
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_fork_queued_messages_sent_message
    ON fork_queued_messages(sent_message_id)
  `;
});
