import type {
  ModelMigrationItem,
  ModelMigrationKind,
  ModelMigrationLeftOut,
  ModelMigrationOptionChange,
  ModelMigrationSetting,
  ModelMigrationTarget,
} from "@t3tools/contracts/modelMigration";
import { msg, part, plural } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export const MODEL_MIGRATION_KIND_LABELS: Record<ModelMigrationKind, string> = {
  setting: msg("Settings"),
  "project-setting": msg("Project settings"),
  favorite: msg("Favorites"),
  "scheduled-task": msg("Scheduled tasks"),
  "send-later": msg("Messages to send later"),
  "queued-run": msg("Queued messages"),
  thread: msg("Threads"),
};

const SETTING_LABELS: Record<ModelMigrationSetting, string> = {
  defaultModelSelection: msg("Default model"),
  fallbackModelSelection: msg("Fallback model"),
  textGenerationModelSelection: msg("Text generation model"),
  sourceControlWriterModelSelection: msg("Source control writer model"),
  reviewGuideModelSelection: msg("Review guide model"),
  speechPostProcessingModelSelection: msg("Cleanup model"),
};

export const MODEL_MIGRATION_STATE_LABELS: Record<
  NonNullable<ModelMigrationItem["state"]>,
  string
> = {
  running: msg("Running"),
  settled: msg("Settled"),
  snoozed: msg("Snoozed"),
  archived: msg("Archived"),
  paused: msg("Paused"),
  failed: msg("Failed"),
};

export function modelMigrationItemTitle(
  { target, title }: { readonly target: ModelMigrationTarget; readonly title: string },
  resolve: MessageResolver,
): string {
  if (target.kind === "favorite") return resolve(msg("Favorite model"));
  if (target.kind === "setting") return resolve(SETTING_LABELS[target.setting]);
  if (target.kind === "project-setting") {
    const setting = resolve(SETTING_LABELS[target.setting]);
    return title === "" ? setting : `${title} · ${setting}`;
  }
  return title === "" ? resolve(msg("Untitled")) : title;
}

export function optionChangeLabel(
  {
    change,
    count,
    from,
    label: option,
    to,
  }: ModelMigrationOptionChange & { readonly count: number },
  resolve: MessageResolver,
): string {
  const text = (value: string | boolean | null) =>
    typeof value === "boolean" ? resolve(value ? msg("On") : msg("Off")) : (value ?? "");
  const before = text(from);
  const after = text(to);
  switch (change) {
    case "dropped":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ option }} (${{ before }}) is removed on ${{ count }} item. The new model doesn't support it.`,
            other: part`${{ option }} (${{ before }}) is removed on ${{ count }} items. The new model doesn't support it.`,
          },
        )}`,
      );
    case "changed":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ option }} changes from ${{ before }} to ${{ after }} on ${{ count }} item.`,
            other: part`${{ option }} changes from ${{ before }} to ${{ after }} on ${{ count }} items.`,
          },
        )}`,
      );
    case "kept":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ option }} stays ${{ after }} on ${{ count }} item instead of using the new model's default.`,
            other: part`${{ option }} stays ${{ after }} on ${{ count }} items instead of using the new model's default.`,
          },
        )}`,
      );
  }
}

export function leftOutLabel(
  { count, reason }: ModelMigrationLeftOut,
  resolve: MessageResolver,
): string {
  switch (reason) {
    case "provider_subagent":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} subagent won't change. Its provider sets the model.`,
            other: part`${{ count }} subagents won't change. Their provider sets the model.`,
          },
        )}`,
      );
    case "moved_away":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} thread now on another machine won't change.`,
            other: part`${{ count }} threads now on another machine won't change.`,
          },
        )}`,
      );
    case "deleted":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} deleted thread won't change.`,
            other: part`${{ count }} deleted threads won't change.`,
          },
        )}`,
      );
  }
}
