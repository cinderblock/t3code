import type {
  ModelMigrationItem,
  ModelMigrationKind,
  ModelMigrationModel,
} from "@t3tools/contracts/modelMigration";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

/**
 * Reads `claude-opus-5-6` or `gpt-5.4-mini`: the version, and the slug without it, so a mini never
 * counts as newer than a full model. Null for a slug without a version.
 */
function parseModelVersion(slug: string) {
  const match = /(?<=^|[-/])\d{1,2}(?:[.-]\d{1,2})*(?=$|[-[:])/.exec(slug);
  if (match === null) return null;
  const rest = `${slug.slice(0, match.index)}#${slug.slice(match.index + match[0].length)}`;
  return {
    // A release date names a build of the same model.
    family: rest.replace(/-\d{4}-?\d{2}-?\d{2}(?=$|[-[:])/, ""),
    version: match[0].split(/[.-]/).map(Number),
  };
}

function isNewer(left: ReadonlyArray<number>, right: ReadonlyArray<number>) {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/** The newest model of the same family that `models` offers, if any is newer than `slug`. */
export function newerModelInFamily<
  Model extends { readonly slug: string; readonly isCustom: boolean },
>(slug: string, models: ReadonlyArray<Model>): Model | null {
  const current = parseModelVersion(slug);
  if (current === null) return null;
  let newest: Model | null = null;
  let version = current.version;
  for (const model of models) {
    if (model.isCustom) continue;
    const candidate = parseModelVersion(model.slug);
    if (candidate?.family !== current.family || !isNewer(candidate.version, version)) continue;
    newest = model;
    version = candidate.version;
  }
  return newest;
}

export interface NewerModelPrompt {
  readonly from: ModelMigrationModel;
  readonly to: ModelMigrationModel;
  readonly count: number;
}

export const newerModelPromptKey = ({ from, to }: Pick<NewerModelPrompt, "from" | "to">) =>
  JSON.stringify([from.instanceId, from.model, to.instanceId, to.model]);

/** What each instance could move up to a newer version of the same model, most used first. */
export function newerModelPrompts(
  machines: ReadonlyArray<{
    readonly usage: ReadonlyArray<ModelMigrationModel & { readonly count: number }>;
    readonly providers: ReadonlyArray<{
      readonly instanceId: ProviderInstanceId;
      readonly enabled: boolean;
      readonly models: ReadonlyArray<{ readonly slug: string; readonly isCustom: boolean }>;
    }>;
  }>,
): ReadonlyArray<NewerModelPrompt> {
  const prompts = new Map<string, NewerModelPrompt>();
  for (const { usage, providers } of machines) {
    for (const { instanceId, model, count } of usage) {
      const provider = providers.find((candidate) => candidate.instanceId === instanceId);
      if (provider?.enabled !== true) continue;
      const newer = newerModelInFamily(model, provider.models);
      if (newer === null) continue;
      const pair = { from: { instanceId, model }, to: { instanceId, model: newer.slug } };
      const key = newerModelPromptKey(pair);
      prompts.set(key, { ...pair, count: (prompts.get(key)?.count ?? 0) + count });
    }
  }
  return [...prompts.values()].sort((left, right) => right.count - left.count);
}

/** Item keys left alone, and kinds left alone whole. What `modelMigration.apply` takes. */
export type ModelMigrationExclusions = ReadonlySet<string>;

type ItemRef = Pick<ModelMigrationItem, "key" | "target">;

export const isModelMigrationItemExcluded = (
  excluded: ModelMigrationExclusions,
  { key, target }: ItemRef,
) => excluded.has(key) || excluded.has(target.kind);

/** Leaves a whole kind alone, or takes all of it back. */
export function toggleModelMigrationKind(
  excluded: ModelMigrationExclusions,
  kind: ModelMigrationKind,
  included: boolean,
): ModelMigrationExclusions {
  const next = new Set([...excluded].filter((key) => key !== kind && !key.startsWith(`${kind}:`)));
  if (!included) next.add(kind);
  return next;
}

/** Leaves one item alone, or takes it back, which splits up a kind that was left alone whole. */
export function toggleModelMigrationItem(
  excluded: ModelMigrationExclusions,
  items: ReadonlyArray<ItemRef>,
  { key, target: { kind } }: ItemRef,
  included: boolean,
): ModelMigrationExclusions {
  const next = new Set(excluded);
  if (next.delete(kind)) {
    for (const item of items) if (item.target.kind === kind) next.add(item.key);
  }
  if (included) next.delete(key);
  else next.add(key);
  return next;
}
