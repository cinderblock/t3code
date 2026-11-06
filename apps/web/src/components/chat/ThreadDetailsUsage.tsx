import type {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  ThreadUsageResult,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectProviderUsageLimits,
  formatDuration,
  type LimitPace,
  limitsNotice,
  paceOf,
  remainingPercent,
} from "@t3tools/shared/usageLimits";
import { useAtomValue } from "@effect/atom-react";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useState, type ReactNode } from "react";

import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { usageEnvironment } from "../../state/quota";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatContextWindowCompactionMessage } from "./ContextWindowMeter.logic";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  ThreadDetailsUsageHistory,
  useThreadDetailsUsageRefresh,
  useUsageAccount,
} from "./ThreadDetailsUsageHistory";

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: "Ahead of pace",
  on: "On pace",
  under: "Under pace",
};

export interface ThreadDetailsUsageInput {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
}

type UsageTone = "error" | "warning" | null;

/**
 * The selected provider's limit windows. Each row reads as room left; the
 * account's history charts open on click or stay open, per settings.
 */
export function ThreadDetailsUsage({
  environmentId,
  providerInstanceId,
  providers,
  sources,
}: Omit<ThreadDetailsUsageInput, "contextWindow">) {
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const chartsMode = useClientSettings((settings) => settings.threadDetailsUsageCharts);
  const [chartsOpenedOnClick, setChartsOpenedOnClick] = useState(false);
  const account = useUsageAccount(environmentId, providerInstanceId);
  const { checkedMs, stale } = useThreadDetailsUsageRefresh({ environmentId, account, nowMs: now });
  const report =
    providerInstanceId !== null
      ? collectProviderUsageLimits(providerInstanceId, providers, sources, now)
      : null;
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const limits =
    report?.accounts.find((entry) => entry.instanceId === providerInstanceId)?.limits ??
    providers.find((provider) => provider.instanceId === providerInstanceId)?.usageLimits;
  if (!limits) return null;
  const notice = limitsNotice(limits);
  const hasHistory = account !== null;
  const chartsOpen = hasHistory && (chartsMode === "always" || chartsOpenedOnClick);
  const toggleCharts =
    hasHistory && chartsMode === "on-click"
      ? { expanded: chartsOpen, onToggle: () => setChartsOpenedOnClick((open) => !open) }
      : undefined;

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title="Usage limits"
      showHeading={false}
    >
      <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        {notice ? (
          <UsageRow
            label="Limits"
            fill={null}
            tone={null}
            value="Unavailable"
            tooltip={<span className="text-foreground">{notice}</span>}
            toggle={toggleCharts}
          />
        ) : (
          limits.windows.map((window) => (
            <LimitRow key={window.id} window={window} now={now} toggle={toggleCharts} />
          ))
        )}
      </div>
      {chartsOpen && account ? (
        <ThreadDetailsUsageHistory
          environmentId={environmentId}
          account={account}
          nowMs={now}
          checkedMs={checkedMs}
          stale={stale}
        />
      ) : null}
    </ThreadDetailsSection>
  );
}

/** What this thread's turns spent: tokens, and the API-equivalent cost the Usage page would show. */
export function ThreadDetailsThreadUsage({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const result = useAtomValue(usageEnvironment.threadUsage({ environmentId, input: { threadId } }));
  const usage = Option.getOrNull(AsyncResult.value(result));
  if (usage === null || usage.models.length === 0) return null;
  const totals = threadUsageTotals(usage);
  const priced = usage.models.some((model) => model.costSource !== "unpriced");
  const estimate = usage.partial || usage.models.some((model) => model.costSource === "unpriced");
  const breakdown = (
    <>
      {usage.models.map((model) => (
        <span key={model.model} className="text-muted-foreground">
          <span className="text-foreground">{model.model}</span>:{" "}
          {model.costSource === "unpriced" ? "no price" : formatUsd(model.costUsd)} ·{" "}
          {formatTokens(model.inputTokens)} in ({formatTokens(model.cachedInputTokens)} cached) ·{" "}
          {formatTokens(model.outputTokens)} out · {model.turns} turn{model.turns === 1 ? "" : "s"}
        </span>
      ))}
      {usage.otherInputTokens + usage.otherOutputTokens > 0 ? (
        <span className="text-muted-foreground">
          Subagents and compaction: {formatTokens(usage.otherInputTokens)} in ·{" "}
          {formatTokens(usage.otherOutputTokens)} out, not priced
        </span>
      ) : null}
      {usage.partial ? (
        <span className="text-muted-foreground">
          Some turns did not report full usage, so this is a floor.
        </span>
      ) : null}
    </>
  );

  return (
    <ThreadDetailsSection
      headingId="thread-details-thread-usage-heading"
      title="Thread usage"
      showHeading={false}
    >
      <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        {priced ? (
          <UsageRow
            label="Cost"
            fill={null}
            tone={null}
            value={`${estimate ? "≥ " : ""}${formatUsd(totals.costUsd)}`}
            tooltip={
              <>
                <span className="text-foreground">
                  API-equivalent cost: {formatUsd(totals.costUsd)}
                </span>
                <span className="text-muted-foreground">
                  At list prices, like the Usage page. Not your subscription bill.
                </span>
                {breakdown}
              </>
            }
          />
        ) : null}
        <UsageRow
          label="Tokens"
          fill={null}
          tone={null}
          value={`${formatTokens(totals.inputTokens)} in · ${formatTokens(totals.outputTokens)} out`}
          tooltip={
            <>
              <span className="text-foreground">
                {totals.inputTokens.toLocaleString("en-US")} input (
                {totals.cachedInputTokens.toLocaleString("en-US")} cached) ·{" "}
                {totals.outputTokens.toLocaleString("en-US")} output
              </span>
              {breakdown}
            </>
          }
        />
      </div>
    </ThreadDetailsSection>
  );
}

function threadUsageTotals(usage: ThreadUsageResult) {
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  for (const model of usage.models) {
    inputTokens += model.inputTokens;
    cachedInputTokens += model.cachedInputTokens;
    outputTokens += model.outputTokens;
    costUsd += model.costUsd;
  }
  return { inputTokens, cachedInputTokens, outputTokens, costUsd };
}

/** The thread's context window. The bar fills as context is used; the tick marks auto-compaction. */
export function ThreadDetailsContext({ usage }: { readonly usage: ContextWindowSnapshot }) {
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const used =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, usage.usedPercentage)))
      : null;
  const threshold = usage.autoCompactThreshold ?? null;
  const tick =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;
  const usedTokens = formatContextWindowTokens(usage.usedTokens);
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title="Context window"
      showHeading={false}
    >
      <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        <UsageRow
          label="Context"
          fill={used}
          tone={used === null ? null : used >= 90 ? "error" : used >= 80 ? "warning" : null}
          tick={tick}
          muted
          value={
            maxTokens !== null
              ? `${usedTokens} / ${formatContextWindowTokens(maxTokens)}`
              : usedTokens
          }
          ariaValue={used !== null ? `${used}% used` : `${usedTokens} tokens used`}
          tooltip={
            <>
              <span className="text-foreground">
                {used !== null ? `Context: ${used}% used` : `Context: ${usedTokens} tokens used`}
              </span>
              {maxTokens !== null ? (
                <span className="text-muted-foreground">
                  {usage.usedTokens.toLocaleString("en-US")} of {maxTokens.toLocaleString("en-US")}{" "}
                  tokens
                </span>
              ) : null}
              {threshold !== null && threshold > 0 ? (
                <span className="text-muted-foreground">
                  {formatContextWindowCompactionMessage(null, threshold)}
                </span>
              ) : null}
            </>
          }
        />
      </div>
    </ThreadDetailsSection>
  );
}

interface UsageRowToggle {
  readonly expanded: boolean;
  readonly onToggle: () => void;
}

function LimitRow({
  window,
  now,
  toggle,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
  readonly toggle: UsageRowToggle | undefined;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const left = remainingPercent(window);
  const pace = paceOf(window, now);
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  return (
    <UsageRow
      label={window.label}
      fill={left}
      tone={left <= 10 ? "error" : left <= 20 ? "warning" : null}
      value={`${left}%`}
      ariaValue={`${left}% left`}
      tooltip={
        <>
          <span className="text-foreground">
            {window.label}: {left}% left
          </span>
          {window.resetsAt && resetsAt > now ? (
            <span className="text-muted-foreground">
              Resets in {formatDuration(resetsAt - now)} ·{" "}
              {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now)}
            </span>
          ) : null}
          {pace ? <span className="text-muted-foreground">{PACE_LABEL[pace]}</span> : null}
          {toggle ? (
            <span className="text-muted-foreground">
              Click to {toggle.expanded ? "hide" : "show"} history
            </span>
          ) : null}
        </>
      }
      toggle={toggle}
    />
  );
}

/** One label, hairline, and value row; the whole row opens the details tooltip. */
function UsageRow({
  label,
  fill,
  tone,
  tick = null,
  value,
  ariaValue = value,
  tooltip,
  muted = false,
  toggle,
}: {
  readonly label: string;
  /** Bar fill from 0 to 100. Null hides the bar. */
  readonly fill: number | null;
  readonly tone: UsageTone;
  /** A marker on the bar, from 0 to 100. */
  readonly tick?: number | null;
  readonly value: string;
  readonly ariaValue?: string;
  readonly tooltip: ReactNode;
  readonly muted?: boolean;
  /** Makes the row a button that shows or hides the usage history. */
  readonly toggle?: UsageRowToggle | undefined;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            tabIndex={0}
            aria-label={`${label}: ${ariaValue}`}
            {...(toggle
              ? {
                  role: "button",
                  "aria-expanded": toggle.expanded,
                  onClick: toggle.onToggle,
                  onKeyDown: (event: React.KeyboardEvent) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    toggle.onToggle();
                  },
                }
              : {})}
            className={cn(
              "col-span-3 grid h-6 grid-cols-subgrid items-center rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]",
              toggle ? "cursor-pointer" : "cursor-default",
            )}
          />
        }
      >
        <span className="max-w-28 truncate text-muted-foreground">{label}</span>
        {fill !== null ? (
          <span className="relative h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20">
            {fill > 0 ? (
              <span
                className={cn(
                  "absolute inset-y-0 left-0 rounded-full",
                  tone === "error"
                    ? "bg-error"
                    : tone === "warning"
                      ? "bg-warning"
                      : muted
                        ? "bg-muted-foreground"
                        : "bg-foreground/80",
                )}
                style={{ width: `max(${fill}%, 6px)` }}
              />
            ) : null}
            {tick !== null ? (
              <span
                aria-hidden
                className="absolute -top-[3px] h-[9px] w-px -translate-x-1/2 bg-foreground/60"
                style={{ left: `${tick}%` }}
              />
            ) : null}
          </span>
        ) : null}
        <span
          className={cn(
            // Text-only rows span the bar column so they never widen the shared value column.
            "text-end font-medium tabular-nums",
            fill === null && "col-span-2",
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : fill === null
                  ? "text-muted-foreground"
                  : "text-foreground/80",
          )}
        >
          {value}
        </span>
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">{tooltip}</div>
      </TooltipPopup>
    </Tooltip>
  );
}
