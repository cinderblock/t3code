import { useAtomValue } from "@effect/atom-react";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  formatResetsIn,
  paceRemainingPercent,
  remainingPercent,
} from "@t3tools/shared/usageLimits";

import { cn } from "~/lib/utils";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useClientSettings } from "../../hooks/useSettings";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { ensureLocalApi } from "../../localApi";
import { useQuietThreadShell } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  orderUsageAccountsForSelection,
  queuedMessagesAtom,
  usageAccountsAtom,
  usageWaitingDriversAtom,
  type UsageAccountView,
} from "../../state/quota";
import { resolveActiveThreadRouteRef } from "../../threadRoutes";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { barColor, ResetCredits } from "../usage/UsageLimits";
import { UsageHistoryChart } from "./UsageHistoryChart";
import {
  emphasizedWeeklyWindowId,
  formatUsageAge,
  oldestUsageCheckMs,
  selectedModelSlugForAccount,
  severityMeterClass,
  sortWindowsForDisplay,
  unavailableLabel,
  usageIsStale,
  windowLongLabel,
  windowScopeName,
  windowShortLabel,
} from "./usagePresentation";
import { useUsageAutoRefresh, useUsageRefreshIntervalMs } from "./useUsageAutoRefresh";

/** Countdowns and the "updated" age only need minute resolution. */
const CLOCK_TICK_MS = 30_000;

/** One meter as three cells of the parent grid: label, track, and "% left". */
function WindowMeter(props: {
  window: ServerProviderUsageWindow;
  emphasized: boolean;
  color: string;
  nowMs: number;
}) {
  const { window, emphasized, color, nowMs } = props;
  // Reads as room left, like upstream's Limits bars, so the two never disagree side by side.
  const left = remainingPercent(window);
  const resetsIn = formatResetsIn(window, nowMs);
  const timeLeft = paceRemainingPercent(window, nowMs);
  const toneClass = severityMeterClass(window);
  const textClass = emphasized ? "font-medium text-foreground/80" : "text-muted-foreground";
  return (
    <>
      <span
        className={cn(
          "whitespace-nowrap text-3xs leading-none",
          textClass,
          !emphasized && "opacity-65",
        )}
      >
        {windowShortLabel(window)}
      </span>
      <span
        className={cn("relative h-2 min-w-6", !emphasized && "opacity-65")}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={left}
        aria-label={`${windowLongLabel(window)}: ${left}% left${resetsIn ? `, ${resetsIn}` : ""}`}
      >
        {/* An inset ring gives the empty track a definite end on dark backgrounds. */}
        <span className="absolute inset-0 overflow-hidden rounded-full bg-muted ring-1 ring-border ring-inset">
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none",
              toneClass,
            )}
            style={{ width: `${left}%`, ...(toneClass === null ? { backgroundColor: color } : {}) }}
          />
          {/* Quartile ticks, drawn over the fill so they stay legible. */}
          {[25, 50, 75].map((tick) => (
            <span
              key={tick}
              className="absolute inset-y-0 w-px bg-background/60"
              style={{ left: `${tick}%` }}
            />
          ))}
        </span>
        {timeLeft !== null ? (
          <span
            aria-hidden
            className="absolute -inset-y-0.5 w-px -translate-x-1/2 bg-foreground/70"
            style={{ left: `${timeLeft}%` }}
          />
        ) : null}
      </span>
      <span
        className={cn(
          "whitespace-nowrap text-right text-3xs tabular-nums leading-none",
          textClass,
          !emphasized && "opacity-65",
        )}
      >
        {left}% left
      </span>
    </>
  );
}

function AccountMeters(props: {
  account: UsageAccountView;
  nowMs: number;
  showAccountLabel: boolean;
}) {
  const { account, nowMs, showAccountLabel } = props;
  const stickySelections = useComposerDraftStore((state) => state.stickyModelSelectionByProvider);
  const selectedModel = selectedModelSlugForAccount(account, stickySelections);
  const notice = unavailableLabel(account.limits);
  const label = showAccountLabel ? (
    <span className="col-span-3 truncate text-3xs text-muted-foreground/70">{account.label}</span>
  ) : null;

  // Say why there are no bars instead of rendering nothing, which looks
  // identical to the feature being broken.
  if (notice !== null) {
    return (
      <>
        {label}
        <span className="col-span-3 flex min-w-0 items-center gap-2 text-3xs text-muted-foreground/70">
          <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
          <span className="truncate">{notice}</span>
        </span>
      </>
    );
  }

  const windows = sortWindowsForDisplay(account.limits.windows);
  const emphasizedWeeklyId = emphasizedWeeklyWindowId(windows, selectedModel);
  const color = accountColor(account);

  return (
    <>
      {label}
      {windows.map((window) => (
        <WindowMeter
          key={window.id}
          window={window}
          emphasized={window.kind === "session" || window.id === emphasizedWeeklyId}
          color={color}
          nowMs={nowMs}
        />
      ))}
    </>
  );
}

function UsageCharts(props: {
  environmentId: EnvironmentId;
  accounts: ReadonlyArray<UsageAccountView>;
  nowMs: number;
}) {
  const { environmentId, accounts, nowMs } = props;
  // Per-account labels only when there is more than one to tell apart.
  const showAccountHeading = accounts.length > 1;

  return (
    <div className="flex flex-col gap-4">
      {accounts.map((account) => {
        const notice = unavailableLabel(account.limits);
        const externalUsage = account.limits.externalUsage;
        const extras = (
          <>
            {externalUsage ? (
              <Button
                size="sm"
                variant="link"
                className="self-start"
                onClick={() => void ensureLocalApi().shell.openExternal(externalUsage.url)}
              >
                Manage usage
              </Button>
            ) : null}
            {account.limits.resetCredits ? (
              <ResetCredits
                environmentId={environmentId}
                input={{ instanceId: account.instanceId }}
                credits={account.limits.resetCredits}
                now={nowMs}
              />
            ) : null}
          </>
        );
        // The meters below already say why there are no charts.
        if (notice !== null) {
          if (!externalUsage && !account.limits.resetCredits) return null;
          return (
            <div key={account.key} className="flex flex-col gap-1">
              {extras}
            </div>
          );
        }
        const windows = sortWindowsForDisplay(account.limits.windows);
        const color = accountColor(account);
        const sessionWindows = windows.filter((window) => window.kind === "session");
        const weeklyWindows = windows.filter((window) => window.kind === "weekly");
        const otherWindows = windows.filter(
          (window) => window.kind !== "session" && window.kind !== "weekly",
        );
        const sessionEta = sessionWindows[0] ? formatResetsIn(sessionWindows[0], nowMs) : null;
        const weeklyReference =
          weeklyWindows.find((window) => windowScopeName(window) === null) ?? weeklyWindows[0];
        const weeklyEta = weeklyReference ? formatResetsIn(weeklyReference, nowMs) : null;
        return (
          <div key={account.key} className="flex flex-col gap-3">
            {showAccountHeading ? (
              <span className="truncate font-medium text-foreground/90 text-xs">
                {account.label}
                {account.plan ? ` · ${account.plan}` : ""}
              </span>
            ) : null}
            {sessionWindows.length > 0 ? (
              <UsageHistoryChart
                environmentId={environmentId}
                instanceId={account.instanceId}
                windows={sessionWindows}
                nowMs={nowMs}
                color={color}
                title={`5-hour window${sessionEta ? ` · ${sessionEta}` : ""}`}
              />
            ) : null}
            {weeklyWindows.length > 0 ? (
              <UsageHistoryChart
                environmentId={environmentId}
                instanceId={account.instanceId}
                windows={weeklyWindows}
                nowMs={nowMs}
                color={color}
                title={`Weekly windows${weeklyEta ? ` · ${weeklyEta}` : ""}`}
              />
            ) : null}
            {otherWindows.map((window) => (
              <UsageHistoryChart
                key={window.id}
                environmentId={environmentId}
                instanceId={account.instanceId}
                windows={[window]}
                nowMs={nowMs}
                color={color}
                title={windowLongLabel(window)}
              />
            ))}
            {extras}
          </div>
        );
      })}
    </div>
  );
}

function accountColor(account: UsageAccountView): string {
  return normalizeProviderAccentColor(account.accentColor) ?? barColor(account.driver);
}

function driverLabel(account: UsageAccountView): string {
  return providerClients.get(account.driver)?.label ?? String(account.driver);
}

function formatClockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/**
 * Usage limits in the sidebar footer, for the open thread's environment (the
 * primary one elsewhere), with the thread's provider account first.
 */
export function SidebarUsagePanel() {
  const routeTarget = useThreadRouteTarget();
  const draftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const threadRef = resolveActiveThreadRouteRef(routeTarget, draftThread);
  const composerTarget =
    routeTarget?.kind === "draft"
      ? routeTarget.draftId
      : routeTarget?.kind === "server"
        ? routeTarget.threadRef
        : null;
  const composerProvider = useComposerDraftStore((store) =>
    composerTarget === null
      ? null
      : (store.getComposerDraft(composerTarget)?.activeProvider ?? null),
  );
  const threadShell = useQuietThreadShell(threadRef);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId =
    threadRef?.environmentId ?? draftThread?.environmentId ?? primaryEnvironmentId;
  if (environmentId === null) return null;
  return (
    <UsagePanel
      environmentId={environmentId}
      selectedInstanceId={composerProvider ?? threadShell?.modelSelection.instanceId ?? null}
    />
  );
}

function UsagePanel(props: {
  environmentId: EnvironmentId;
  selectedInstanceId: ProviderInstanceId | null;
}) {
  const { environmentId, selectedInstanceId } = props;
  const allAccounts = useAtomValue(usageAccountsAtom(environmentId));
  const accounts = orderUsageAccountsForSelection(allAccounts, selectedInstanceId);
  const waitingDrivers = useAtomValue(usageWaitingDriversAtom(environmentId));
  const queuedMessages = useAtomValue(queuedMessagesAtom(environmentId));
  const refreshIntervalMs = useUsageRefreshIntervalMs(environmentId);
  const chartsMode = useClientSettings((settings) => settings.sidebarUsageCharts);
  const [chartsOpenedOnClick, setChartsOpenedOnClick] = useState(false);
  const chartsOpen = chartsMode === "always" || chartsOpenedOnClick;
  // Charts fetch their own history, so they mount on first open and then stay
  // mounted to let the close animate.
  const [chartsMounted, setChartsMounted] = useState(chartsOpen);
  if (chartsOpen && !chartsMounted) setChartsMounted(true);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Advance the clock while visible, and at once on becoming visible again so
  // a catch-up read starts the moment the panel is back on screen.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interval timer and document visibility listener drive the countdown clock
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") setNowMs(Date.now());
    };
    const interval = window.setInterval(tick, CLOCK_TICK_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  const checkedMs = oldestUsageCheckMs(accounts);
  useUsageAutoRefresh({ environmentId, checkedMs, nowMs, refreshIntervalMs });
  const stale = usageIsStale(checkedMs, nowMs, refreshIntervalMs);

  if (accounts.length === 0) {
    if (waitingDrivers.length === 0) return null;
    // A provider that reports usage but has not published limits yet is
    // waiting on its first probe, which can take a while after startup. Say
    // so: an empty panel looks identical to the feature being broken.
    const waitingOn = waitingDrivers
      .map((driver) => providerClients.get(driver)?.label ?? String(driver))
      .join(", ");
    return (
      <div
        role="status"
        data-sidebar-usage="true"
        className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-2 text-3xs text-muted-foreground/70"
      >
        <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
        <span className="truncate">Waiting for usage data from {waitingOn}</span>
      </div>
    );
  }

  const headlineAccount =
    accounts.find((account) => unavailableLabel(account.limits) === null) ?? accounts[0]!;
  const drivers = new Set(accounts.map(driverLabel));
  const headline = [
    drivers.size === 1 ? `${driverLabel(headlineAccount)} usage` : "Usage limits",
    headlineAccount.plan ?? null,
    accounts.length > 1 ? `${accounts.length} accounts` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
  const pendingQueuedCount = queuedMessages.filter(
    (message) => message.status === "pending" || message.status === "sending",
  ).length;
  const headlineStatus = [
    unavailableLabel(headlineAccount.limits) === null && checkedMs !== null
      ? `Updated ${formatClockTime(checkedMs)} (${formatUsageAge(checkedMs, nowMs)})`
      : null,
    pendingQueuedCount > 0
      ? `${pendingQueuedCount} queued message${pendingQueuedCount === 1 ? "" : "s"}`
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");

  const meters = (
    <>
      <span
        className={cn(
          "grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5",
          // Old numbers must not pass for current ones.
          stale && "opacity-50 grayscale",
        )}
      >
        {accounts.map((account) => (
          <AccountMeters
            key={account.key}
            account={account}
            nowMs={nowMs}
            showAccountLabel={accounts.length > 1}
          />
        ))}
      </span>
      {stale && checkedMs !== null && !chartsOpen ? (
        <span className="text-3xs text-warning tabular-nums">
          Updated {formatUsageAge(checkedMs, nowMs)}
        </span>
      ) : null}
    </>
  );

  return (
    <div
      data-sidebar-usage="true"
      className="flex flex-col overflow-hidden rounded-lg border border-border/60"
    >
      {/* Grid rows animate between 0fr and 1fr, so the charts need no height measuring. */}
      <div
        className="grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: chartsOpen ? "1fr" : "0fr" }}
        aria-hidden={!chartsOpen}
        inert={!chartsOpen}
      >
        <div className="min-h-0 overflow-hidden">
          {chartsMounted ? (
            <>
              <div className="flex items-start justify-between gap-2 px-2.5 pt-2">
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate font-medium text-foreground/80 text-xs">
                    {headline}
                  </span>
                  {headlineStatus.length > 0 ? (
                    <span
                      className={cn(
                        "truncate text-3xs",
                        stale ? "text-warning" : "text-muted-foreground",
                      )}
                    >
                      {headlineStatus}
                    </span>
                  ) : null}
                </span>
                {chartsMode === "on-click" ? (
                  <Button
                    variant="ghost-muted"
                    size="icon-micro"
                    onClick={() => setChartsOpenedOnClick(false)}
                    aria-label="Hide usage charts"
                  >
                    <ChevronDownIcon />
                  </Button>
                ) : null}
              </div>
              <div className="max-h-[50dvh] overflow-y-auto px-2.5 pt-2 pb-2.5">
                <UsageCharts environmentId={environmentId} accounts={accounts} nowMs={nowMs} />
              </div>
            </>
          ) : null}
        </div>
      </div>

      {chartsMode === "on-click" ? (
        <button
          type="button"
          onClick={() => setChartsOpenedOnClick((open) => !open)}
          aria-expanded={chartsOpen}
          aria-label={chartsOpen ? "Hide usage charts" : "Show usage charts"}
          className={cn(
            "flex w-full cursor-pointer flex-col gap-1 px-2.5 py-2 text-left outline-none",
            "hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            chartsOpen && "border-t border-border/60",
          )}
        >
          {meters}
        </button>
      ) : (
        <div className="flex flex-col gap-1 border-t border-border/60 px-2.5 py-2">{meters}</div>
      )}
    </div>
  );
}
