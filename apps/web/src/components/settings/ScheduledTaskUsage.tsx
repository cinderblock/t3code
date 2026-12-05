import type { EnvironmentId, ScheduledTaskId, UsageProviderKind } from "@t3tools/contracts";
import { formatPercent, formatTokens, formatUsd, makeWindow } from "@t3tools/shared/usageFormat";
import type { MergedAttribution, ScheduledTaskUsageTotals } from "@t3tools/shared/usageMerge";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useUsage } from "../../state/usage";
import { readUsagePagePreferences } from "../usage/usagePagePreferences";
import { WINDOW_OPTIONS } from "../usage/usageShortcuts";

export interface ScheduledTaskUsageReadout {
  readonly periodLabel: string;
  readonly attribution: MergedAttribution;
  /** Environments whose usage is in; a task elsewhere has no figure yet. */
  readonly reported: ReadonlySet<EnvironmentId>;
}

/** Reads usage over the Usage page's period, so both pages show the same shares. */
export function useScheduledTaskUsage(): ScheduledTaskUsageReadout | null {
  const m = useMessages();
  const [{ window, days, hiddenProviders }] = useState(() => {
    const preferences = readUsagePagePreferences();
    return {
      days: preferences.windowDays,
      window: makeWindow(
        preferences.windowDays,
        undefined,
        preferences.windowDays === 1 ? "hour" : "day",
      ),
      hiddenProviders: new Set<UsageProviderKind>(preferences.hiddenProviders),
    };
  });
  const { merged, selectedEnvironments } = useUsage(window, null, hiddenProviders);
  const reported = new Set(
    selectedEnvironments.flatMap((environment) =>
      environment.summary?.attribution === undefined ? [] : [environment.environmentId],
    ),
  );
  if (reported.size === 0) return null;
  const option = WINDOW_OPTIONS.find((entry) => entry.days === days);
  return {
    periodLabel: option === undefined ? "" : m(option.label),
    attribution: merged.attribution,
    reported,
  };
}

function findScheduledTaskUsage(
  readout: ScheduledTaskUsageReadout,
  environmentId: EnvironmentId,
  taskId: ScheduledTaskId,
): ScheduledTaskUsageTotals | null {
  return (
    readout.attribution.scheduledTasks.find(
      (task) => task.environmentId === environmentId && task.taskId === taskId,
    ) ?? null
  );
}

export function ScheduledTasksUsageSummary({
  readout,
}: {
  readonly readout: ScheduledTaskUsageReadout | null;
}) {
  const locale = useLocale();
  if (readout === null) return null;
  const total = readout.attribution.scheduledTotal;
  return (
    <p className="px-3 pb-2 text-xs text-muted-foreground tabular-nums sm:px-4">
      <T>
        All scheduled tasks, <Var>{readout.periodLabel}</Var>:{" "}
        <Var>{formatTokens(total.totalTokens)}</Var> tokens ·{" "}
        <Var>{formatUsd(total.costUsd, locale)}</Var> · <Var>{formatPercent(total.tokenShare)}</Var>{" "}
        of usage
      </T>
    </p>
  );
}

export function ScheduledTaskUsageLabel({
  readout,
  environmentId,
  taskId,
}: {
  readonly readout: ScheduledTaskUsageReadout | null;
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTaskId;
}) {
  const gt = useGT();
  if (readout === null || !readout.reported.has(environmentId)) return null;
  const usage = findScheduledTaskUsage(readout, environmentId, taskId);
  return (
    <span className="tabular-nums">
      {usage === null
        ? gt("No usage, {period}", { period: readout.periodLabel })
        : gt("{tokens} tokens · {share} of usage, {period}", {
            tokens: formatTokens(usage.totalTokens),
            share: formatPercent(usage.tokenShare),
            period: readout.periodLabel,
          })}
    </span>
  );
}
