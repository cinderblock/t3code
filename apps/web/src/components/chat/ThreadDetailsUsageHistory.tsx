import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages, Var } from "gt-react";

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

export type LimitGroup = "session" | "long";

/** 5-hour rows chart on their own; weekly, model-scoped and longer windows share one toggle. */
export function limitGroupOf(window: { readonly kind: string }): LimitGroup {
  return window.kind === "session" ? "session" : "long";
}

/** History charts for one group of an account's limit windows. */
export function ThreadDetailsUsageCharts(props: {
  readonly environmentId: EnvironmentId;
  readonly account: UsageAccountView;
  readonly group: LimitGroup;
  readonly nowMs: number;
}) {
  const { environmentId, account, group, nowMs } = props;
  const gt = useGT();
  const messages = useMessages();
  const color = normalizeProviderAccentColor(account.accentColor) ?? barColor(account.driver);
  // The rows above already say why there are no charts.
  const windows =
    unavailableLabel(account.limits) === null
      ? sortWindowsForDisplay(account.limits.windows).filter(
          (window) => limitGroupOf(window) === group,
        )
      : [];
  const chart = (key: string, charted: typeof windows, title: string) => (
    <UsageHistoryChart
      key={key}
      environmentId={environmentId}
      instanceId={account.instanceId}
      windows={charted}
      nowMs={nowMs}
      color={color}
      title={title}
    />
  );
  // Each chart opens under its own row, which already names the window.
  const titled = (fallback: string, window: (typeof windows)[number] | undefined) => {
    const eta = window ? formatResetsIn(window, nowMs, messages) : null;
    return eta ? eta.charAt(0).toUpperCase() + eta.slice(1) : fallback;
  };

  if (windows.length === 0) return null;
  if (group === "session") {
    return (
      <div className="col-span-3 px-2.5 pt-1 pb-2">
        {chart("session", windows, titled(gt("5-hour window"), windows[0]))}
      </div>
    );
  }
  const weeklyWindows = windows.filter((window) => window.kind === "weekly");
  const otherWindows = windows.filter((window) => window.kind !== "weekly");
  const weeklyReference =
    weeklyWindows.find((window) => windowScopeName(window) === null) ?? weeklyWindows[0];
  return (
    <div className="col-span-3 flex flex-col gap-3 px-2.5 pt-1 pb-2">
      {weeklyWindows.length > 0
        ? chart("weekly", weeklyWindows, titled(gt("Weekly windows"), weeklyReference))
        : null}
      {otherWindows.map((window) => chart(window.id, [window], windowLongLabel(window, messages)))}
    </div>
  );
}

/** Plan, freshness, the provider's usage page and reset credits, under any open chart. */
export function ThreadDetailsUsageFooter(props: {
  readonly environmentId: EnvironmentId;
  readonly account: UsageAccountView;
  readonly nowMs: number;
  readonly checkedMs: number | null;
  readonly stale: boolean;
}) {
  const { environmentId, account, nowMs, checkedMs, stale } = props;
  const externalUsage = account.limits.externalUsage;
  return (
    <div className="flex flex-col gap-2 px-2.5 pb-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        {checkedMs !== null ? (
          // Each part stays whole and wraps as a unit when the panel is narrow.
          <span
            className={cn(
              "flex min-w-0 flex-wrap gap-x-2 text-3xs *:max-w-full *:truncate",
              stale ? "text-warning" : "text-muted-foreground",
            )}
          >
            {account.plan ? <span>{account.plan}</span> : null}
            <span>
              <T>
                Updated <Var>{formatClockTime(checkedMs)}</Var> (
                <Var>{formatUsageAge(checkedMs, nowMs)}</Var>)
              </T>
            </span>
          </span>
        ) : null}
        {externalUsage ? (
          <Button
            size="xs"
            variant="link"
            onClick={() => void ensureLocalApi().shell.openExternal(externalUsage.url)}
          >
            <T>Manage usage</T>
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
