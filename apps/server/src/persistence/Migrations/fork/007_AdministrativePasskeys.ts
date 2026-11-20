import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

/**
 * Fork migration 7: a passkey enrolled from a fully administrative session signs in with the
 * administrative scopes current at sign-in, so later upstream permissions don't strand it.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE fork_auth_passkeys ADD COLUMN administrative INTEGER NOT NULL DEFAULT 0
  `;
});
