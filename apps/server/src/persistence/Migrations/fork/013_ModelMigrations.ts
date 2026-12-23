import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

/**
 * Fork migration 13 — what each bulk model change replaced, so it can be undone.
 *
 * An item is written as `pending` before its change is made, so a crash between the two still
 * leaves something to undo from. A null `after_json` means the item was removed.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_model_migrations (
      migration_id TEXT PRIMARY KEY,
      from_json TEXT NOT NULL,
      to_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_model_migration_items (
      migration_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      position INTEGER NOT NULL,
      title TEXT NOT NULL,
      target_json TEXT NOT NULL,
      before_json TEXT NOT NULL,
      after_json TEXT,
      state TEXT NOT NULL,
      PRIMARY KEY (migration_id, item_key)
    )
  `;
});
