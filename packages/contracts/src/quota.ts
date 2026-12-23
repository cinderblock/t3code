import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { UsageCostSource } from "./usage.ts";

/**
 * Usage history: one sample per limit window each time an instance publishes limits with a new
 * `checkedAt`, keyed on the instance and the provider's window id (`five_hour`, `seven_day`).
 */

export const UsageHistorySample = Schema.Struct({
  capturedAt: IsoDateTime,
  /** Used share of the window, 0–100, as the provider reported it. */
  percent: Schema.Number,
  resetsAt: Schema.NullOr(IsoDateTime),
});
export type UsageHistorySample = typeof UsageHistorySample.Type;

export const UsageHistoryInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  /** `ServerProviderUsageWindow.id`. */
  windowId: TrimmedNonEmptyString,
  /** Inclusive ISO bound; the server defaults to the last seven days. */
  since: Schema.optional(IsoDateTime),
});
export type UsageHistoryInput = typeof UsageHistoryInput.Type;

export const UsageHistoryResult = Schema.Struct({
  samples: Schema.Array(UsageHistorySample),
});
export type UsageHistoryResult = typeof UsageHistoryResult.Type;

export class UsageHistoryError extends Schema.TaggedError<UsageHistoryError>()(
  "UsageHistoryError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/**
 * Restarts even pace at current usage for an account's limits of one length, or puts the
 * original pace back. Applies to every instance signed in to the same account.
 */
export const UsageSetPaceStartInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  kind: Schema.Literals(["session", "weekly", "monthly"]),
  /** True starts from here; false undoes it. */
  fromHere: Schema.Boolean,
});
export type UsageSetPaceStartInput = typeof UsageSetPaceStartInput.Type;

export const UsageSetPaceStartResult = Schema.Struct({
  /** False when no limit was ahead of pace, or there was nothing to undo. */
  changed: Schema.Boolean,
});
export type UsageSetPaceStartResult = typeof UsageSetPaceStartResult.Type;

/**
 * Thread usage — what one thread's provider turns spent, summed from the
 * per-turn token usage the adapters record and priced like the Usage page.
 */

export const ThreadUsageInput = Schema.Struct({
  threadId: ThreadId,
});
export type ThreadUsageInput = typeof ThreadUsageInput.Type;

export const ThreadUsageModel = Schema.Struct({
  /** Native model id as the provider reported it, or the run's selected model. */
  model: TrimmedNonEmptyString,
  /** Includes cache reads and cache writes. */
  inputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  cacheCreationTokens: NonNegativeInt,
  /** Includes reasoning tokens. */
  outputTokens: NonNegativeInt,
  reasoningTokens: NonNegativeInt,
  /** Turns whose main agent ran on this model. Zero when only subagents used it. */
  turns: NonNegativeInt,
  /** The part of the token counts above from native subagents and compaction. */
  otherInputTokens: NonNegativeInt,
  otherOutputTokens: NonNegativeInt,
  /** API-equivalent cost in USD; zero when `costSource` is `unpriced`. */
  costUsd: Schema.Number,
  costSource: UsageCostSource,
});
export type ThreadUsageModel = typeof ThreadUsageModel.Type;

export const ThreadUsageResult = Schema.Struct({
  models: Schema.Array(ThreadUsageModel),
  /** Subagent and compaction tokens reported without a model split; counted but not priced. */
  otherInputTokens: NonNegativeInt,
  otherOutputTokens: NonNegativeInt,
  /** Some turns reported partial or no usage, so the totals are a floor. */
  partial: Schema.Boolean,
});
export type ThreadUsageResult = typeof ThreadUsageResult.Type;

export class ThreadUsageError extends Schema.TaggedError<ThreadUsageError>()("ThreadUsageError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
