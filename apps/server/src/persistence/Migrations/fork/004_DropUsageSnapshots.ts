import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

/**
 * Fork migration 4: drops `fork_usage_snapshots`; usage limits now come from upstream's provider
 * snapshots. `fork_usage_samples` stays as the history chart's series.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TABLE IF EXISTS fork_usage_snapshots`;
});
