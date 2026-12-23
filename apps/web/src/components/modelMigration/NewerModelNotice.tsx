import {
  newerModelPromptKey,
  newerModelPrompts,
} from "@t3tools/client-runtime/state/model-migration";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT } from "gt-react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { InlineButton } from "../ui/button";
import { openModelMigration } from "./modelMigrationDialogStore";
import {
  modelMigrationUsage,
  nameModel,
  offeredModels,
  useModelMigrationMachines,
} from "./useModelMigrationMachines";

const DISMISSED_KEY = "t3code:newer-model-notices-dismissed:v1";
const DismissedPairs = Schema.Array(Schema.String);
const NONE_DISMISSED: ReadonlyArray<string> = [];

/** One line in the model picker while saved items still use an older version of a model. */
export function NewerModelNotice({ onRequestClose }: { onRequestClose: (() => void) | undefined }) {
  const gt = useGT();
  const { deviceModels, machines } = useModelMigrationMachines();
  const [dismissed, setDismissed] = useLocalStorage(DISMISSED_KEY, NONE_DISMISSED, DismissedPairs);
  const prompt = newerModelPrompts(modelMigrationUsage({ deviceModels, machines })).find(
    (candidate) => !dismissed.includes(newerModelPromptKey(candidate)),
  );
  if (prompt === undefined) return null;
  const offered = offeredModels(machines);
  const { count, from, to } = prompt;
  const newer = nameModel(offered, to).name;
  const older = nameModel(offered, from).name;
  return (
    <p className="shrink-0 border-t border-border/70 px-3 py-2 text-xs leading-snug text-muted-foreground">
      {gt`${plural(
        { count },
        {
          one: part`${{ newer }} is available. ${{ count }} item still uses ${{ older }}.`,
          other: part`${{ newer }} is available. ${{ count }} items still use ${{ older }}.`,
        },
      )}`}{" "}
      <InlineButton
        onClick={() => {
          onRequestClose?.();
          openModelMigration({ from, to });
        }}
      >
        <T>Review</T>
      </InlineButton>{" "}
      <InlineButton
        tone="muted"
        onClick={() => setDismissed((pairs) => [...pairs, newerModelPromptKey(prompt)])}
      >
        <T>Dismiss</T>
      </InlineButton>
    </p>
  );
}
