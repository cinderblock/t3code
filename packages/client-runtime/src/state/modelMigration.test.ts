import { expect, it } from "vite-plus/test";

import { newerModelInFamily } from "./modelMigration.ts";

const models = [
  "claude-opus-5-5",
  "claude-opus-5-6",
  "claude-fable-6",
  "claude-opus-5-6[1m]",
  "claude-haiku-5-5",
  "gpt-5.4",
  "gpt-5.10",
  "gpt-6-mini",
].map((slug) => ({ slug, isCustom: false }));

// A wrong match offers to move every thread to a different kind of model.
it.each([
  ["claude-opus-5-5", "claude-opus-5-6"],
  ["claude-opus-4-5-20251101", "claude-opus-5-6"],
  ["claude-opus-4-20250514", "claude-opus-5-6"],
  ["claude-opus-5-5[1m]", "claude-opus-5-6[1m]"],
  ["claude-opus-5-6", undefined],
  ["claude-haiku-5-5-20260401", undefined],
  ["gpt-5.4", "gpt-5.10"],
  ["gpt-5-codex", undefined],
  ["default", undefined],
])("the newer version of %s is %s", (slug, newer) => {
  expect(newerModelInFamily(slug, models)?.slug).toBe(newer);
});
