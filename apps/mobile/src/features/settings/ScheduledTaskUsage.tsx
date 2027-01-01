import type { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { formatPercent, formatTokens, formatUsd, makeWindow } from "@t3tools/shared/usageFormat";
import type { MergedAttribution } from "@t3tools/shared/usageMerge";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";

import { AppText as Text } from "../../components/ui/AppText";
import { useUsage } from "../../state/usage";

// The Usage screen opens on the same window, so both show the same shares.
const WINDOW_DAYS = 30;
const NO_HIDDEN_PROVIDERS: ReadonlySet<UsageProviderKind> = new Set();

export interface ScheduledTaskUsageReadout {
  readonly attribution: MergedAttribution;
  /** Environments whose usage is in; a task elsewhere has no figure yet. */
  readonly reported: ReadonlySet<EnvironmentId>;
}

export function useScheduledTaskUsage(): ScheduledTaskUsageReadout | null {
  const [window] = useState(() => makeWindow(WINDOW_DAYS));
  const { merged, selectedEnvironments } = useUsage(window, null, NO_HIDDEN_PROVIDERS);
  const reported = new Set(
    selectedEnvironments.flatMap((environment) =>
      environment.summary?.attribution === undefined ? [] : [environment.environmentId],
    ),
  );
  if (reported.size === 0) return null;
  return { attribution: merged.attribution, reported };
}

export function ScheduledTasksUsageSummary(props: {
  readonly readout: ScheduledTaskUsageReadout | null;
}) {
  if (props.readout === null) return null;
  const total = props.readout.attribution.scheduledTotal;
  return (
    <Text className="px-2 text-sm tabular-nums text-foreground-muted">
      <T>
        All scheduled tasks, past 30 days: <Var>{formatTokens(total.totalTokens)}</Var> tokens ·{" "}
        <Var>{formatUsd(total.costUsd)}</Var> · <Var>{formatPercent(total.tokenShare)}</Var> of
        usage
      </T>
    </Text>
  );
}

export function ScheduledTaskUsageLabel(props: {
  readonly readout: ScheduledTaskUsageReadout | null;
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTaskId;
}) {
  const gt = useGT();
  const { readout } = props;
  if (readout === null || !readout.reported.has(props.environmentId)) return null;
  const usage = readout.attribution.scheduledTasks.find(
    (task) => task.environmentId === props.environmentId && task.taskId === props.taskId,
  );
  return (
    <Text className="text-sm tabular-nums text-foreground-muted" numberOfLines={1}>
      {usage === undefined
        ? gt`No usage, past 30 days`
        : gt`${{ tokens: formatTokens(usage.totalTokens) }} tokens · ${{ share: formatPercent(usage.tokenShare) }} of usage, past 30 days`}
    </Text>
  );
}
