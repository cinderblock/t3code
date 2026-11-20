import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

/**
 * Fork migration 3: one row per account holding the last good encoded `AccountUsageSnapshot`, so a
 * restart while the usage endpoint is rate-limited doesn't leave the meters blank.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_usage_snapshots (
      account_key TEXT PRIMARY KEY,
      captured_at TEXT NOT NULL,
      snapshot_json TEXT NOT NULL
    )
  `;
});
