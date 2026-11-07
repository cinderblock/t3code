import { describe, expect, it } from "vite-plus/test";

import {
  mergePricedGroups,
  summarizeThreadUsage,
  toPricedRecord,
  type ThreadUsageRow,
} from "./ThreadUsage.ts";

const row = (
  usage: Record<string, unknown>,
  options: { driver?: string; selection?: Record<string, unknown> } = {},
): ThreadUsageRow => ({
  usage_json: JSON.stringify({ usageScope: "main_agent", hasSubagents: false, ...usage }),
  driver: options.driver ?? "claudeAgent",
  selection_json: options.selection ? JSON.stringify(options.selection) : null,
});

const complete = (inputTokens: number, outputTokens: number, extra: Record<string, unknown> = {}) =>
  ({ usageStatus: "complete", inputTokens, outputTokens, ...extra }) as const;

describe("summarizeThreadUsage", () => {
  it("sums turns per reported model", () => {
    const summary = summarizeThreadUsage([
      row(complete(100, 10, { cachedInputTokens: 60, models: ["claude-fable-5-1"] })),
      row(complete(50, 5, { cachedInputTokens: 20, models: ["claude-fable-5-1"] })),
      row(complete(30, 3, { models: ["claude-haiku-5-5"] })),
    ]);
    expect(summary.partial).toBe(false);
    expect(summary.groups).toEqual([
      expect.objectContaining({
        model: "claude-fable-5-1",
        speed: "standard",
        inputTokens: 150,
        cachedInputTokens: 80,
        outputTokens: 15,
        turns: 2,
      }),
      expect.objectContaining({ model: "claude-haiku-5-5", inputTokens: 30, turns: 1 }),
    ]);
  });

  it("falls back to the run's selected model when the turn names none", () => {
    const summary = summarizeThreadUsage([
      row(complete(10, 1), { selection: { instanceId: "claudeAgent", model: "claude-opus-5-5" } }),
      row(complete(10, 1)),
    ]);
    expect(summary.groups.map((group) => group.model)).toEqual(["claude-opus-5-5", "unknown"]);
  });

  it("prices Codex and Claude turns at the run's speed tier", () => {
    const fast = {
      instanceId: "codex",
      model: "gpt-6",
      options: [{ id: "fastMode", value: true }],
    };
    const summary = summarizeThreadUsage([
      row(complete(10, 1, { models: ["gpt-6"] }), { driver: "codex", selection: fast }),
      row(complete(10, 1, { models: ["gpt-6"] }), { driver: "codex" }),
      row(complete(10, 1), {
        selection: { ...fast, instanceId: "claudeAgent", model: "claude-opus-5-5" },
      }),
      row(complete(10, 1, { models: ["glm-5"] }), { driver: "opencode", selection: fast }),
    ]);
    expect(summary.groups.map((group) => [group.model, group.speed])).toEqual([
      ["gpt-6", "fast"],
      ["gpt-6", "standard"],
      ["claude-opus-5-5", "fast"],
      ["glm-5", "standard"],
    ]);
  });

  it("skips local commands, flags partial usage and keeps unattributed usage apart", () => {
    const summary = summarizeThreadUsage([
      row(complete(500, 50, { localCommand: true })),
      row({ usageStatus: "partial", outputTokens: 7, models: ["m"] }),
      row(complete(10, 1, { models: ["m"], otherUsage: { inputTokens: 40, outputTokens: 4 } })),
      { usage_json: null, driver: null, selection_json: null },
    ]);
    expect(summary.partial).toBe(true);
    expect(summary.otherInputTokens).toBe(40);
    expect(summary.otherOutputTokens).toBe(4);
    expect(summary.groups).toEqual([
      expect.objectContaining({ model: "m", inputTokens: 10, outputTokens: 8, turns: 2 }),
    ]);
  });

  it("prices split subagent usage under its own model, at the main model's speed when shared", () => {
    const fast = {
      instanceId: "claudeAgent",
      model: "opus",
      options: [{ id: "fastMode", value: true }],
    };
    const split = (model: string, inputTokens: number, outputTokens: number) => ({
      model,
      inputTokens,
      cachedInputTokens: inputTokens / 2,
      cacheCreationTokens: 0,
      outputTokens,
    });
    const summary = summarizeThreadUsage([
      row(
        complete(10, 1, {
          models: ["opus"],
          otherUsage: {
            inputTokens: 300,
            outputTokens: 30,
            models: [split("opus", 100, 10), split("haiku", 200, 20)],
          },
        }),
        { selection: fast },
      ),
    ]);
    expect(summary.otherInputTokens).toBe(0);
    expect(summary.groups).toEqual([
      expect.objectContaining({
        model: "opus",
        speed: "fast",
        inputTokens: 110,
        cachedInputTokens: 50,
        outputTokens: 11,
        otherInputTokens: 100,
        turns: 1,
      }),
      expect.objectContaining({
        model: "haiku",
        speed: "standard",
        inputTokens: 200,
        otherOutputTokens: 20,
        turns: 0,
      }),
    ]);
  });
});

describe("toPricedRecord", () => {
  it("splits cache reads and writes out of the input total", () => {
    const [group] = summarizeThreadUsage([
      row(complete(100, 10, { cachedInputTokens: 60, cacheCreationTokens: 30, models: ["m"] })),
    ]).groups;
    expect(toPricedRecord(group!).totals).toMatchObject({
      uncachedInputTokens: 10,
      cachedInputTokens: 60,
      cacheCreationTokens: 30,
    });
  });
});

describe("mergePricedGroups", () => {
  it("folds a model's speed tiers into one row, most expensive first", () => {
    const { groups } = summarizeThreadUsage([
      row(complete(10, 1, { models: ["cheap"] })),
      row(complete(10, 1, { models: ["gpt-6"] }), {
        driver: "codex",
        selection: {
          instanceId: "codex",
          model: "gpt-6",
          options: [{ id: "fastMode", value: true }],
        },
      }),
      row(complete(10, 1, { models: ["gpt-6"] }), { driver: "codex" }),
    ]);
    const models = mergePricedGroups(groups, [
      { costUsd: 0, costSource: "unpriced" },
      { costUsd: 2, costSource: "modelPriced" },
      { costUsd: 1, costSource: "modelPriced" },
    ]);
    expect(
      models.map((model) => [model.model, model.turns, model.costUsd, model.costSource]),
    ).toEqual([
      ["gpt-6", 2, 3, "modelPriced"],
      ["cheap", 1, 0, "unpriced"],
    ]);
  });
});
