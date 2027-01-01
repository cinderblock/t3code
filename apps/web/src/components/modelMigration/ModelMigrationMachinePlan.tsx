import {
  isModelMigrationItemExcluded,
  type ModelMigrationExclusions,
  toggleModelMigrationItem,
  toggleModelMigrationKind,
} from "@t3tools/client-runtime/state/model-migration";
import type {
  ModelMigrationItem,
  ModelMigrationKind,
  ModelMigrationPreviewResult,
} from "@t3tools/contracts/modelMigration";
import {
  countModelMigrationKinds,
  countModelMigrationOptionChanges,
} from "@t3tools/shared/modelMigration";
import { LegendList } from "@legendapp/list/react";
import { ChevronRightIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  leftOutLabel,
  MODEL_MIGRATION_KIND_LABELS,
  MODEL_MIGRATION_STATE_LABELS,
  modelMigrationItemTitle,
  optionChangeLabel,
} from "./modelMigrationCopy";

/** What moves on one machine, by kind, with every item one click away. */
export function ModelMigrationMachinePlan({
  preview,
  excluded,
  onExcludedChange,
}: {
  readonly preview: ModelMigrationPreviewResult;
  readonly excluded: ModelMigrationExclusions;
  readonly onExcludedChange: (next: ModelMigrationExclusions) => void;
}) {
  const m = useMessages();
  const { items, leftOut } = preview;
  const chosen = items.filter((item) => !isModelMigrationItemExcluded(excluded, item));
  const notes = [
    ...countModelMigrationOptionChanges(chosen).map((change) => optionChangeLabel(change, m)),
    ...leftOut.map((entry) => leftOutLabel(entry, m)),
  ];
  return (
    <>
      {items.length === 0 ? null : (
        <ul className="divide-y rounded-lg border">
          {countModelMigrationKinds(items).map(({ kind }) => (
            <KindRow
              key={kind}
              kind={kind}
              items={items.filter(({ target }) => target.kind === kind)}
              excluded={excluded}
              onExcludedChange={onExcludedChange}
            />
          ))}
        </ul>
      )}
      {notes.length === 0 ? null : (
        <ul className="space-y-0.5 text-xs text-muted-foreground">
          {notes.map((note) => (
            <li key={note} className="wrap-anywhere">
              {note}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const VISIBLE_ROWS = 8;

/** Virtual, since a model in daily use collects thousands of threads. */
export function ModelMigrationItemList<Item extends { readonly key: string }>({
  items,
  rowHeight,
  extraData,
  renderItem,
}: {
  readonly items: ReadonlyArray<Item>;
  readonly rowHeight: number;
  readonly extraData?: unknown;
  readonly renderItem: (item: Item) => ReactNode;
}) {
  return (
    <div style={{ height: Math.min(items.length, VISIBLE_ROWS) * rowHeight }}>
      <LegendList<Item>
        data={items}
        keyExtractor={(item) => item.key}
        estimatedItemSize={rowHeight}
        extraData={extraData}
        className="h-full overscroll-contain"
        renderItem={({ item }) => renderItem(item)}
      />
    </div>
  );
}

function KindRow({
  kind,
  items,
  excluded,
  onExcludedChange,
}: {
  readonly kind: ModelMigrationKind;
  readonly items: ReadonlyArray<ModelMigrationItem>;
  readonly excluded: ModelMigrationExclusions;
  readonly onExcludedChange: (next: ModelMigrationExclusions) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const label = m(MODEL_MIGRATION_KIND_LABELS[kind]);
  const included = items.filter((item) => !isModelMigrationItemExcluded(excluded, item)).length;
  return (
    <Collapsible render={<li />}>
      <div className="flex items-center gap-2 py-1 ps-3 pe-1.5 text-sm">
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
          <Checkbox
            checked={included > 0}
            indeterminate={included > 0 && included < items.length}
            onCheckedChange={() =>
              onExcludedChange(toggleModelMigrationKind(excluded, kind, included < items.length))
            }
          />
          <span className="min-w-0 truncate font-medium">{label}</span>
        </label>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {included === items.length
            ? items.length
            : gt`${{ included }} of ${{ total: items.length }}`}
        </span>
        <CollapsibleTrigger
          aria-label={gt`Show each item: ${{ kind: label }}`}
          render={<Button type="button" size="icon-xs" variant="ghost-muted" />}
          className="[&[data-panel-open]>svg]:rotate-90"
        >
          <ChevronRightIcon />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel>
        <div className="border-t">
          <ModelMigrationItemList
            items={items}
            rowHeight={28}
            extraData={excluded}
            renderItem={(item) => (
              <label className="flex h-7 cursor-pointer items-center gap-2.5 ps-6 pe-3 text-xs">
                <Checkbox
                  checked={!isModelMigrationItemExcluded(excluded, item)}
                  onCheckedChange={(checked) =>
                    onExcludedChange(toggleModelMigrationItem(excluded, items, item, checked))
                  }
                />
                <span dir="auto" className="min-w-0 flex-1 truncate">
                  {modelMigrationItemTitle(item, m)}
                </span>
                {item.state === undefined ? null : (
                  <span className="shrink-0 text-muted-foreground">
                    {m(MODEL_MIGRATION_STATE_LABELS[item.state])}
                  </span>
                )}
              </label>
            )}
          />
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
