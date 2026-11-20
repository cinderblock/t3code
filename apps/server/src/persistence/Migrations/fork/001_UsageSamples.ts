import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

/**
 * Fork migration 1: usage sample history. Fork tables are `fork_`-prefixed so upstream can never
 * collide with them; a legacy unprefixed table is renamed rather than recreated, keeping its rows.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name IN ('usage_samples', 'fork_usage_samples')
  `;
  const names = tables.map((table) => table.name);
  if (names.includes("usage_samples") && !names.includes("fork_usage_samples")) {
    yield* sql`ALTER TABLE usage_samples RENAME TO fork_usage_samples`;
    yield* sql`DROP INDEX IF EXISTS idx_usage_samples_window`;
  }

  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_usage_samples (
      account_key TEXT NOT NULL,
      window_id TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      percent REAL NOT NULL,
      resets_at TEXT,
      PRIMARY KEY (account_key, window_id, captured_at)
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_fork_usage_samples_window
    ON fork_usage_samples(account_key, window_id, captured_at)
  `;
});
