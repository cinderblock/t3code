/**
 * Sums a thread's provider-turn `turnTokenUsage` and prices it with the Usage page's rates.
 * The run's model selection fills in a missing model and the priced speed tier.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import {
  type ThreadUsageInput,
  type ThreadUsageModel,
  type ThreadUsageResult,
  ThreadUsageError,
} from "@t3tools/contracts/quota";
import type { UsageSpeed } from "@t3tools/provider-core/server/usage";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { getCodexServiceTierOptionValue } from "../codexModelOptions.ts";
import * as UsageService from "../usage/UsageService.ts";
import type { PricedRecord } from "../usage/usagePricing.ts";

const decodeUsage = Schema.decodeUnknownOption(Schema.fromJsonString(TurnTokenUsage));
const decodeSelection = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));

const UNKNOWN_MODEL = "unknown";

export interface ThreadUsageRow {
  readonly usage_json: string | null;
  readonly driver: string | null;
  readonly selection_json: string | null;
}

export interface ThreadUsageGroup {
  readonly model: string;
  readonly speed: UsageSpeed;
  inputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  turns: number;
  otherInputTokens: number;
  otherOutputTokens: number;
}

export interface ThreadUsageSummary {
  readonly groups: ReadonlyArray<ThreadUsageGroup>;
  readonly otherInputTokens: number;
  readonly otherOutputTokens: number;
  readonly partial: boolean;
}

/** Drivers whose selection sets a priced speed: Codex service tiers and Claude's fast mode. */
const SPEED_DRIVERS: ReadonlySet<string> = new Set(["codex", "claudeAgent"]);

function selectionSpeed(selection: ModelSelection | null): UsageSpeed {
  const tier = getCodexServiceTierOptionValue(selection);
  if (tier === "fast" || tier === "priority") return "fast";
  if (tier === "ultrafast") return "ultrafast";
  return "standard";
}

function groupFor(groups: Map<string, ThreadUsageGroup>, model: string, speed: UsageSpeed) {
  const key = `${speed}|${model}`;
  let group = groups.get(key);
  if (group === undefined) {
    group = {
      model,
      speed,
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      turns: 0,
      otherInputTokens: 0,
      otherOutputTokens: 0,
    };
    groups.set(key, group);
  }
  return group;
}

/** Groups turns by model and speed. Pure, exported for tests. */
export function summarizeThreadUsage(rows: ReadonlyArray<ThreadUsageRow>): ThreadUsageSummary {
  const groups = new Map<string, ThreadUsageGroup>();
  let otherInputTokens = 0;
  let otherOutputTokens = 0;
  let partial = false;
  for (const row of rows) {
    const usage = Option.getOrNull(decodeUsage(row.usage_json));
    // A local command's counters describe that command, not model work.
    if (usage === null || usage.localCommand === true) continue;
    if (usage.usageStatus !== "complete") partial = true;
    const selection = Option.getOrNull(decodeSelection(row.selection_json));
    const model = usage.models?.[0] ?? selection?.model ?? UNKNOWN_MODEL;
    const speed =
      row.driver !== null && SPEED_DRIVERS.has(row.driver) ? selectionSpeed(selection) : "standard";
    const group = groupFor(groups, model, speed);
    group.inputTokens += usage.inputTokens ?? 0;
    group.cachedInputTokens += usage.cachedInputTokens ?? 0;
    group.cacheCreationTokens += usage.cacheCreationTokens ?? 0;
    group.outputTokens += usage.outputTokens ?? 0;
    group.reasoningTokens += usage.reasoningTokens ?? 0;
    group.turns += 1;
    // Native subagents without a thread of their own count here; the main model keeps its speed.
    const otherModels = usage.otherUsage?.models;
    if (otherModels === undefined) {
      otherInputTokens += usage.otherUsage?.inputTokens ?? 0;
      otherOutputTokens += usage.otherUsage?.outputTokens ?? 0;
      continue;
    }
    for (const other of otherModels) {
      const target = groupFor(groups, other.model, other.model === model ? speed : "standard");
      target.inputTokens += other.inputTokens;
      target.cachedInputTokens += other.cachedInputTokens;
      target.cacheCreationTokens += other.cacheCreationTokens;
      target.outputTokens += other.outputTokens;
      target.otherInputTokens += other.inputTokens;
      target.otherOutputTokens += other.outputTokens;
    }
  }
  return { groups: [...groups.values()], otherInputTokens, otherOutputTokens, partial };
}

export function toPricedRecord(group: ThreadUsageGroup): PricedRecord {
  return {
    model: group.model,
    speed: group.speed,
    reportedCostUsd: null,
    totals: {
      // Turn usage counts cache reads and writes inside its input total.
      uncachedInputTokens: Math.max(
        0,
        group.inputTokens - group.cachedInputTokens - group.cacheCreationTokens,
      ),
      cachedInputTokens: group.cachedInputTokens,
      cacheCreationTokens: group.cacheCreationTokens,
      outputTokens: group.outputTokens,
      reasoningTokens: group.reasoningTokens,
    },
  };
}

/** Speed tiers of one model fold into a single row once priced. */
export function mergePricedGroups(
  groups: ReadonlyArray<ThreadUsageGroup>,
  priced: ReadonlyArray<{
    readonly costUsd: number;
    readonly costSource: ThreadUsageModel["costSource"];
  }>,
): ReadonlyArray<ThreadUsageModel> {
  const byModel = new Map<string, ThreadUsageModel>();
  groups.forEach((group, index) => {
    const price = priced[index]!;
    const previous = byModel.get(group.model);
    byModel.set(group.model, {
      model: group.model,
      inputTokens: (previous?.inputTokens ?? 0) + group.inputTokens,
      cachedInputTokens: (previous?.cachedInputTokens ?? 0) + group.cachedInputTokens,
      cacheCreationTokens: (previous?.cacheCreationTokens ?? 0) + group.cacheCreationTokens,
      outputTokens: (previous?.outputTokens ?? 0) + group.outputTokens,
      reasoningTokens: (previous?.reasoningTokens ?? 0) + group.reasoningTokens,
      turns: (previous?.turns ?? 0) + group.turns,
      otherInputTokens: (previous?.otherInputTokens ?? 0) + group.otherInputTokens,
      otherOutputTokens: (previous?.otherOutputTokens ?? 0) + group.otherOutputTokens,
      costUsd: (previous?.costUsd ?? 0) + price.costUsd,
      // Unpriced only when no tier of the model could be priced.
      costSource:
        previous === undefined || previous.costSource === "unpriced"
          ? price.costSource
          : previous.costSource,
    });
  });
  return [...byModel.values()].toSorted((a, b) => b.costUsd - a.costUsd);
}

export class ThreadUsage extends Context.Service<
  ThreadUsage,
  {
    readonly getThreadUsage: (
      input: ThreadUsageInput,
    ) => Effect.Effect<ThreadUsageResult, ThreadUsageError>;
  }
>()("t3/quota/ThreadUsage") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const usage = yield* UsageService.UsageService;

  const readRows = (threadId: ThreadId) =>
    // The first running event of an attempt carries its selection, before any steering.
    sql<ThreadUsageRow>`
      WITH turns AS (
        SELECT run_attempt_id,
          json_extract(payload_json, '$.turnTokenUsage') AS usage_json,
          json_extract(payload_json, '$.nativeTurnRef.driver') AS driver
        FROM orchestration_v2_projection_provider_turns
        WHERE thread_id = ${threadId}
          AND json_extract(payload_json, '$.turnTokenUsage') IS NOT NULL
      ),
      selections AS (
        SELECT attempt.attempt_id,
          (
            SELECT json_extract(event.payload_json, '$.modelSelection')
            FROM orchestration_events AS event
            WHERE event.aggregate_kind = 'thread'
              AND event.application_event_version = 2
              AND event.stream_id = attempt.thread_id
              AND event.event_type = 'run.updated'
              AND json_extract(event.payload_json, '$.id') = attempt.run_id
              AND json_extract(event.payload_json, '$.activeAttemptId') = attempt.attempt_id
              AND json_extract(event.payload_json, '$.status') = 'running'
            ORDER BY event.sequence
            LIMIT 1
          ) AS selection_json
        FROM orchestration_v2_projection_run_attempts AS attempt
        WHERE attempt.thread_id = ${threadId}
          AND attempt.attempt_id IN (SELECT run_attempt_id FROM turns)
      )
      SELECT turns.usage_json, turns.driver, selections.selection_json
      FROM turns
      LEFT JOIN selections ON selections.attempt_id = turns.run_attempt_id
    `.pipe(NodeSqliteClient.readOnly);

  const getThreadUsage = Effect.fn("ThreadUsage.getThreadUsage")(
    function* (input: ThreadUsageInput) {
      const summary = summarizeThreadUsage(yield* readRows(input.threadId));
      const priced = yield* usage.priceRecords(summary.groups.map(toPricedRecord));
      return {
        models: mergePricedGroups(summary.groups, priced),
        otherInputTokens: summary.otherInputTokens,
        otherOutputTokens: summary.otherOutputTokens,
        partial: summary.partial,
      } satisfies ThreadUsageResult;
    },
    Effect.mapError(
      (cause) => new ThreadUsageError({ message: "Could not read this thread's usage.", cause }),
    ),
  );

  return ThreadUsage.of({ getThreadUsage });
});

export const layer = Layer.effect(ThreadUsage, make);
