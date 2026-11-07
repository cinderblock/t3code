import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

/** Fork migration 10 — projects carry labels. NULL reads as no labels. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE projection_projects ADD COLUMN labels_json TEXT`;
});
