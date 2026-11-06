import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { formatResetsIn } from "@t3tools/shared/usageLimits";

import { ensureLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { usageAccountsAtom, type UsageAccountView } from "../../state/quota";
import { UsageHistoryChart } from "../quota/UsageHistoryChart";
import {
  formatUsageAge,
  oldestUsageCheckMs,
  sortWindowsForDisplay,
  unavailableLabel,
  usageIsStale,
  windowLongLabel,
  windowScopeName,
} from "../quota/usagePresentation";
import { useUsageAutoRefresh, useUsageRefreshIntervalMs } from "../quota/useUsageAutoRefresh";
import { Button } from "../ui/button";
import { barColor, ResetCredits } from "../usage/UsageLimits";

export function useUsageAccount(
  environmentId: EnvironmentId,
  providerInstanceId: ProviderInstanceId | null,
): UsageAccountView | null {
  const accounts = useAtomValue(usageAccountsAtom(environmentId));
  if (providerInstanceId === null) return null;
  return accounts.find((account) => account.instanceIds.includes(providerInstanceId)) ?? null;
}

/** Re-probes the account's limits while they are on screen; see useUsageAutoRefresh. */
export function useThreadDetailsUsageRefresh(input: {
  readonly environmentId: EnvironmentId;
  readonly account: UsageAccountView | null;
  readonly nowMs: number;
}) {
  const refreshIntervalMs = useUsageRefreshIntervalMs(input.environmentId);
  const checkedMs = input.account ? oldestUsageCheckMs([input.account]) : null;
  useUsageAutoRefresh({
    environmentId: input.environmentId,
    checkedMs,
    nowMs: input.nowMs,
    refreshIntervalMs,
  });
  return { checkedMs, stale: usageIsStale(checkedMs, input.nowMs, refreshIntervalMs) };
}

function formatClockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** History charts for one account's limit windows, grouped by session, weekly and the rest. */
export function ThreadDetailsUsageHistory(props: {
  readonly environmentId: EnvironmentId;
  readonly account: UsageAccountView;
  readonly nowMs: number;
  readonly checkedMs: number | null;
  readonly stale: boolean;
}) {
  const { environmentId, account, nowMs, checkedMs, stale } = props;
  const externalUsage = account.limits.externalUsage;
  const color = normalizeProviderAccentColor(account.accentColor) ?? barColor(account.driver);
  // The rows above already say why there are no charts.
  const windows =
    unavailableLabel(account.limits) === null ? sortWindowsForDisplay(account.limits.windows) : [];
  const sessionWindows = windows.filter((window) => window.kind === "session");
  const weeklyWindows = windows.filter((window) => window.kind === "weekly");
  const otherWindows = windows.filter(
    (window) => window.kind !== "session" && window.kind !== "weekly",
  );
  const sessionEta = sessionWindows[0] ? formatResetsIn(sessionWindows[0], nowMs) : null;
  const weeklyReference =
    weeklyWindows.find((window) => windowScopeName(window) === null) ?? weeklyWindows[0];
  const weeklyEta = weeklyReference ? formatResetsIn(weeklyReference, nowMs) : null;
  const chart = (key: string, group: typeof windows, title: string) => (
    <UsageHistoryChart
      key={key}
      environmentId={environmentId}
      instanceId={account.instanceId}
      windows={group}
      nowMs={nowMs}
      color={color}
      title={title}
    />
  );

  return (
    <div className="flex flex-col gap-3 px-2.5 pt-1 pb-1.5">
      {sessionWindows.length > 0
        ? chart("session", sessionWindows, `5-hour window${sessionEta ? ` · ${sessionEta}` : ""}`)
        : null}
      {weeklyWindows.length > 0
        ? chart("weekly", weeklyWindows, `Weekly windows${weeklyEta ? ` · ${weeklyEta}` : ""}`)
        : null}
      {otherWindows.map((window) => chart(window.id, [window], windowLongLabel(window)))}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        {checkedMs !== null ? (
          <span className={cn("text-3xs", stale ? "text-warning" : "text-muted-foreground")}>
            {[
              account.plan,
              `Updated ${formatClockTime(checkedMs)} (${formatUsageAge(checkedMs, nowMs)})`,
            ]
              .filter((part): part is string => part !== undefined)
              .join(" · ")}
          </span>
        ) : null}
        {externalUsage ? (
          <Button
            size="xs"
            variant="link"
            onClick={() => void ensureLocalApi().shell.openExternal(externalUsage.url)}
          >
            Manage usage
          </Button>
        ) : null}
      </div>
      {account.limits.resetCredits ? (
        <ResetCredits
          environmentId={environmentId}
          input={{ instanceId: account.instanceId }}
          credits={account.limits.resetCredits}
          now={nowMs}
        />
      ) : null}
    </div>
  );
}
