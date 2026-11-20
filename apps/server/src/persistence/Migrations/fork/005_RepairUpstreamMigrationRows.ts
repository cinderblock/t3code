import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

/**
 * Fork migration 5: deletes the fork's old rows (ids 33–36) from `effect_sql_migrations`, which
 * would make Effect's migrator silently skip upstream migrations at or below them. Matches on id
 * AND name, since upstream's own 33–36 carry different names.
 */
const STALE_ROWS: ReadonlyArray<{ readonly id: number; readonly name: string }> = [
  { id: 33, name: "UsageSamples" },
  { id: 34, name: "QueuedMessages" },
  { id: 35, name: "UsageSamples" },
  { id: 36, name: "QueuedMessages" },
];

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  for (const row of STALE_ROWS) {
    yield* sql`
      DELETE FROM effect_sql_migrations WHERE migration_id = ${row.id} AND name = ${row.name}
    `;
  }
});
