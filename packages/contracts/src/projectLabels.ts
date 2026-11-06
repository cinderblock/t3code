import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ThreadTag } from "./threadTags.ts";

const PROJECT_LABELS_MAX = 32;

/** Same rules as a thread tag: trimmed, one line, exact match. */
export const ProjectLabel = ThreadTag;
export type ProjectLabel = typeof ProjectLabel.Type;

export const ProjectLabels = Schema.Array(ProjectLabel).check(
  Schema.isMaxLength(PROJECT_LABELS_MAX),
);

/** Labels read back from storage or a peer. Lenient so a later label rule never fails a whole project. */
export const StoredProjectLabels = Schema.Array(Schema.String).pipe(
  Schema.catchDecoding(() => Effect.succeedSome([])),
);

/** Drops repeats, keeping first-seen order. */
export function normalizeProjectLabels(labels: ReadonlyArray<string>): ReadonlyArray<string> {
  return [...new Set(labels.map((label) => label.trim()).filter((label) => label !== ""))];
}
