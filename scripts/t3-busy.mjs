// Prints the T3 Code work a restart would cut off (started runs, requests waiting on the user) as a
// JSON array. Queued runs are left out: they haven't started, and boot recovery resumes them. Opens the live WAL-mode database read-only, so it never blocks the app.
//
//   node scripts/t3-busy.mjs <path to statev2.sqlite>
import * as NodeSqlite from "node:sqlite";

const db = new NodeSqlite.DatabaseSync(process.argv[2], { readOnly: true });
const runs = db
  .prepare(
    `SELECT r.status, t.title
     FROM orchestration_v2_projection_runs r
     JOIN orchestration_v2_projection_threads t USING (thread_id)
     WHERE r.status IN ('starting', 'preparing', 'running', 'waiting')`,
  )
  .all();
const requests = db
  .prepare(
    `SELECT q.kind AS status, t.title
     FROM orchestration_v2_projection_runtime_requests q
     JOIN orchestration_v2_projection_threads t USING (thread_id)
     WHERE q.status = 'pending'`,
  )
  .all();
console.log(JSON.stringify([...runs, ...requests]));
