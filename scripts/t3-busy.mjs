// Prints what a restart would cut off (started runs, requests waiting on the user, and clients
// someone is using) as a JSON array. Queued runs are left out: they haven't started, and boot recovery resumes them. Opens the live WAL-mode database read-only, so it never blocks the app.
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
// Clients on any machine report the thread they show while "Record active time" is on. The six
// minutes outlast a report from a client built before the one-minute checkpoint, which sent every
// five, and cover a new-thread draft started from a thread: drafts are not reported.
const clients = db
  .prepare(
    `SELECT DISTINCT 'in use' AS status, session_label AS title
     FROM fork_activity_intervals
     WHERE ended_at > ?`,
  )
  .all(new Date(Date.now() - 6 * 60_000).toISOString());
console.log(JSON.stringify([...runs, ...requests, ...clients]));
