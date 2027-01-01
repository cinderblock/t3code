import {
  ModelMigrationKind,
  type ModelMigrationOptionChange,
  type ModelMigrationTarget,
} from "@t3tools/contracts/modelMigration";

/** How many items of each kind there are, in the order they move. */
export const countModelMigrationKinds = (
  items: ReadonlyArray<{ readonly target: ModelMigrationTarget }>,
) =>
  ModelMigrationKind.literals.flatMap((kind) => {
    const count = items.filter(({ target }) => target.kind === kind).length;
    return count === 0 ? [] : [{ kind, count }];
  });

/** The same change on many items, once, with how many it happens to. */
export function countModelMigrationOptionChanges(
  items: ReadonlyArray<{ readonly optionChanges: ReadonlyArray<ModelMigrationOptionChange> }>,
) {
  const counted = new Map<string, ModelMigrationOptionChange & { count: number }>();
  for (const change of items.flatMap(({ optionChanges }) => optionChanges)) {
    const key = [change.id, change.change, change.from, change.to].join("\n");
    const seen = counted.get(key);
    if (seen === undefined) counted.set(key, { ...change, count: 1 });
    else seen.count += 1;
  }
  return [...counted.values()];
}
