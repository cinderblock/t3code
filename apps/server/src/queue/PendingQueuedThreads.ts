import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadBlock } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

/**
 * Threads holding a send-later message that has not gone out yet. A read-only view of the
 * queue table, kept apart from `QueuedMessageService` because building that service starts
 * its dispatcher, and a second dispatcher would race the first on `claim`.
 */
export class PendingQueuedThreads extends Context.Service<
  PendingQueuedThreads,
  {
    readonly threadIds: Effect.Effect<ReadonlySet<ThreadId>, SqlError.SqlError>;
    /** Whether `threadId` already holds a message that sends when `block` ends. */
    readonly sendsWhenReleased: (
      threadId: ThreadId,
      block: Pick<OrchestrationV2ThreadBlock, "threadId" | "environmentId" | "until">,
    ) => Effect.Effect<boolean, SqlError.SqlError>;
  }
>()("t3/queue/PendingQueuedThreads") {}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threadIds = sql<{ readonly threadId: string }>`
    SELECT DISTINCT thread_id AS "threadId"
    FROM fork_queued_messages
    WHERE status IN ('pending', 'sending')
  `.pipe(Effect.map((rows) => new Set(rows.map((row) => ThreadId.make(row.threadId)))));
  const sendsWhenReleased: PendingQueuedThreads["Service"]["sendsWhenReleased"] = Effect.fn(
    "PendingQueuedThreads.sendsWhenReleased",
  )(function* (threadId, block) {
    const rows = yield* sql`
      SELECT 1
      FROM fork_queued_messages
      WHERE thread_id = ${threadId}
        AND status IN ('pending', 'sending')
        AND json_extract(trigger_json, '$.type') = 'thread'
        AND json_extract(trigger_json, '$.threadId') = ${block.threadId}
        AND json_extract(trigger_json, '$.environmentId') IS ${block.environmentId ?? null}
        AND json_extract(trigger_json, '$.until') = ${block.until}
      LIMIT 1
    `;
    return rows.length > 0;
  });
  return PendingQueuedThreads.of({ threadIds, sendsWhenReleased });
});

export const layer = Layer.effect(PendingQueuedThreads, make);
