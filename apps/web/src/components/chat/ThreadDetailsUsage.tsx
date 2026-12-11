import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type ThreadId,
  type ThreadUsageResult,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  type LimitPace,
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { useAtomValue } from "@effect/atom-react";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { formatDuration, formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { msg, part, plural, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentScope } from "../../state/session";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { usageEnvironment } from "../../state/quota";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UsageAccessDialog } from "../usage/UsageAccessDialog";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { type LimitGroup, limitGroups, limitRowLabel } from "../quota/usagePresentation";
import { usePaceOptions } from "../usage/UsageLimits";
import {
  ThreadDetailsUsageCharts,
  ThreadDetailsUsageFooter,
  useThreadDetailsUsageRefresh,
  useUsageAccount,
} from "./ThreadDetailsUsageHistory";
import {
  nextPoolReset,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
};

export interface ThreadDetailsUsageInput {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
}

export type UsageTone = "error" | "warning" | null;

function limitTone(left: number): UsageTone {
  if (left <= 10) return "error";
  if (left <= 20) return "warning";
  return null;
}

/**
 * The selected provider's limit windows. Each row reads as room left and opens the usage page; when
 * history charts toggle on click (per settings), the 5-hour rows and the longer windows each open
 * their charts instead.
 */
export function ThreadDetailsUsage({
  environmentId,
  providerInstanceId,
  model,
  providers,
  sources,
}: Omit<ThreadDetailsUsageInput, "contextWindow"> & { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const m = useMessages();
  const chartsMode = useClientSettings((settings) => settings.threadDetailsUsageCharts);
  const [openedGroups, setOpenedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const account = useUsageAccount(environmentId, providerInstanceId);
  const { checkedMs, stale } = useThreadDetailsUsageRefresh({ environmentId, account, nowMs: now });
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);
  if (!resolved && quotas.length === 0) return null;
  // HTTP quota rows replace an instance's "Unavailable" row rather than sit under it.
  const instanceLimits =
    resolved?.kind === "instance" &&
    (quotas.length === 0 || limitsNotice(resolved.limits, m) === null)
      ? resolved.limits
      : null;
  const notice = instanceLimits ? limitsNotice(instanceLimits, m) : null;
  const groups = instanceLimits && notice === null ? limitGroups(instanceLimits.windows, m) : [];
  const isOpen = (group: string) =>
    account !== null && (chartsMode === "always" || openedGroups.has(group));
  const toggleFor = (group: string): UsageRowToggle | undefined =>
    account !== null && chartsMode === "on-click"
      ? {
          expanded: isOpen(group),
          onToggle: () =>
            setOpenedGroups((open) => {
              const next = new Set(open);
              if (!next.delete(group)) next.add(group);
              return next;
            }),
        }
      : undefined;
  const anyOpen = groups.some((group) => isOpen(group.key));

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={gt`Usage limits`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        {resolved?.kind === "pool"
          ? resolved.windows.map((window) => <PoolRow key={window.id} window={window} now={now} />)
          : null}
        {resolved?.kind === "instance" &&
        resolved.limits.needsUsageAccess &&
        providerInstanceId !== null ? (
          <UsageAccessRow
            environmentId={environmentId}
            instanceId={providerInstanceId}
            providers={providers}
          />
        ) : notice ? (
          <UsageRow
            label={gt({ context: "usage limits row label" })`Limits`}
            fill={null}
            tone={null}
            value={gt`Unavailable`}
            description={[notice]}
            tooltip={<span className="text-foreground">{notice}</span>}
            opensUsage
          />
        ) : (
          groups.map((group) => (
            <LimitGroupRows key={group.key} group={group} toggle={toggleFor(group.key)} now={now}>
              {isOpen(group.key) && account ? (
                <ThreadDetailsUsageCharts
                  environmentId={environmentId}
                  account={account}
                  group={group}
                  nowMs={now}
                />
              ) : null}
            </LimitGroupRows>
          ))
        )}
        {quotas.map(({ key, accountLabel, window }) => (
          <LimitRow
            key={key}
            window={window}
            label={limitRowLabel(window, m)}
            now={now}
            accountLabel={accountLabel}
          />
        ))}
      </div>
      {anyOpen && account ? (
        <ThreadDetailsUsageFooter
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

/**
 * One group's heading, rows, then charts. The heading names the window length, and when it is
 * shared, when it resets. With a toggle, one button covers all the group's rows.
 */
function LimitGroupRows({
  group,
  toggle,
  now,
  children,
}: {
  readonly group: LimitGroup;
  readonly toggle: UsageRowToggle | undefined;
  readonly now: number;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const paceOptions = usePaceOptions();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const { windows } = group;
  const resetsIn = group.sharedReset ? formatResetsIn(group.sharedReset, now, m) : null;
  const heading =
    group.title === null ? null : (
      <div className="col-span-3 truncate px-2.5 pt-1.5 text-2xs text-muted-foreground">
        {resetsIn ? `${group.title} · ${resetsIn}` : group.title}
      </div>
    );
  const ticks = windows.map((window) => paceRemainingPercent(window, now, paceOptions));
  const sharedTick = sharedPaceTick(ticks);
  const rows = (
    <>
      {windows.map((window, index) => (
        <LimitRow
          key={window.id}
          window={window}
          label={limitRowLabel(window, m)}
          now={now}
          tick={sharedTick === null ? ticks[index]! : null}
          gridRow={index + 1}
          expanded={toggle?.expanded}
          grouped={toggle !== undefined}
        />
      ))}
      {sharedTick !== null ? (
        // One line through every bar; rows are placed explicitly so it can overlap them.
        <span
          aria-hidden
          className="pointer-events-none relative col-start-2"
          style={{ gridRow: `1 / span ${windows.length}` }}
        >
          <span
            className="absolute inset-y-[7.5px] w-px -translate-x-1/2 bg-foreground/60"
            style={{ left: `${usageLimitDisplayPercent(sharedTick, showUsed)}%` }}
          />
        </span>
      ) : null}
    </>
  );
  if (!toggle) {
    return (
      <>
        {heading}
        <div className="col-span-3 grid grid-cols-subgrid">{rows}</div>
        {children}
      </>
    );
  }
  return (
    <>
      {heading}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={toggle.expanded}
        aria-label={gt`Usage history: ${{ windows: windows.map((window) => gt`${{ window: window.label }} ${{ percent: remainingPercent(window) }}% left`).join(", ") }}`}
        onClick={toggle.onToggle}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          toggle.onToggle();
        }}
        className="col-span-3 grid cursor-pointer grid-cols-subgrid rounded-lg outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
      >
        {rows}
      </div>
      {children}
    </>
  );
}

/** Windows on the same clock (Weekly and its model-scoped siblings) share one pace line. */
function sharedPaceTick(ticks: ReadonlyArray<number | null>): number | null {
  if (ticks.length < 2) return null;
  const known = ticks.filter((tick): tick is number => tick !== null);
  if (known.length !== ticks.length) return null;
  const min = Math.min(...known);
  return Math.max(...known) - min <= 1 ? min : null;
}

/** What this thread's turns spent: tokens, and the API-equivalent cost the Usage page would show. */
export function ThreadDetailsThreadUsage({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const result = useAtomValue(usageEnvironment.threadUsage({ environmentId, input: { threadId } }));
  const usage = Option.getOrNull(AsyncResult.value(result));
  if (usage === null || usage.models.length === 0) return null;
  const totals = threadUsageTotals(usage);
  const priced = usage.models.some((model) => model.costSource !== "unpriced");
  const unattributed = usage.otherInputTokens + usage.otherOutputTokens > 0;
  const estimate =
    usage.partial || unattributed || usage.models.some((model) => model.costSource === "unpriced");
  const breakdown = (
    <>
      {usage.models.map((model) => (
        <span key={model.model} className="text-muted-foreground">
          <span className="text-foreground">{model.model}</span>:{" "}
          {model.costSource === "unpriced"
            ? gt({ context: "model usage cost" })`no price`
            : formatUsd(model.costUsd)}{" "}
          ·{" "}
          {gt`${{ input: formatTokens(model.inputTokens) }} in (${{ cached: formatTokens(model.cachedInputTokens) }} cached) · ${{ output: formatTokens(model.outputTokens) }} out`}
          {model.turns > 0
            ? ` · ${gt`${plural({ count: model.turns }, { one: part`${{ count: model.turns }} turn`, other: part`${{ count: model.turns }} turns` })}`}`
            : ""}
          {model.otherInputTokens + model.otherOutputTokens > 0
            ? ` · ${gt`subagents and compaction ${{ input: formatTokens(model.otherInputTokens) }} in`}`
            : ""}
        </span>
      ))}
      {unattributed ? (
        <span className="text-muted-foreground">
          <T>
            Older subagent and compaction usage without a model:{" "}
            <Var>{formatTokens(usage.otherInputTokens)}</Var> in ·{" "}
            <Var>{formatTokens(usage.otherOutputTokens)}</Var> out, counted but not priced
          </T>
        </span>
      ) : null}
      {usage.partial ? (
        <span className="text-muted-foreground">
          <T>Some turns did not report full usage, so this is a floor.</T>
        </span>
      ) : null}
    </>
  );

  return (
    <ThreadDetailsSection
      headingId="thread-details-thread-usage-heading"
      title={gt`Thread usage`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        {priced ? (
          <UsageRow
            label={gt({ context: "usage row label" })`Cost`}
            fill={null}
            tone={null}
            value={`${estimate ? "≥ " : ""}${formatUsd(totals.costUsd)}`}
            tooltip={
              <>
                <span className="text-foreground">
                  <T>
                    API-equivalent cost: <Var>{formatUsd(totals.costUsd)}</Var>
                  </T>
                </span>
                <span className="text-muted-foreground">
                  <T>At list prices, like the Usage page. Not your subscription bill.</T>
                </span>
                {breakdown}
              </>
            }
          />
        ) : null}
        <UsageRow
          label={gt({ context: "usage row label" })`Tokens`}
          fill={null}
          tone={null}
          value={gt`${{ input: formatTokens(totals.inputTokens) }} in · ${{ output: formatTokens(totals.outputTokens) }} out`}
          tooltip={
            <>
              <span className="text-foreground">
                <T>
                  <Var>{totals.inputTokens.toLocaleString("en-US")}</Var> input (
                  <Var>{totals.cachedInputTokens.toLocaleString("en-US")}</Var> cached) ·{" "}
                  <Var>{totals.outputTokens.toLocaleString("en-US")}</Var> output
                </T>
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
  let inputTokens = usage.otherInputTokens;
  let cachedInputTokens = 0;
  let outputTokens = usage.otherOutputTokens;
  let costUsd = 0;
  for (const model of usage.models) {
    inputTokens += model.inputTokens;
    cachedInputTokens += model.cachedInputTokens;
    outputTokens += model.outputTokens;
    costUsd += model.costUsd;
  }
  return { inputTokens, cachedInputTokens, outputTokens, costUsd };
}

/** Limits that need T3 to read the agent's sign-in, which the user has not allowed yet. */
function UsageAccessRow({
  environmentId,
  instanceId,
  providers,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providers: readonly ServerProvider[];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const canAnswer = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  if (provider === undefined) return null;
  return (
    <>
      <div className="col-span-3 grid h-6 grid-cols-subgrid items-center px-2.5">
        <span className="text-muted-foreground">
          {gt({ context: "usage limits row label" })`Limits`}
        </span>
        <span className="col-span-2 text-end">
          {canAnswer ? (
            <Button size="micro" variant="outline" onClick={() => setOpen(true)}>
              {gt({ context: "allow reading an agent's usage limits" })`Set up`}
            </Button>
          ) : (
            <span className="text-muted-foreground">{gt`Unavailable`}</span>
          )}
        </span>
      </div>
      {open ? (
        <UsageAccessDialog
          prompts={[
            {
              environmentId,
              environmentLabel: "",
              instanceId,
              driver: provider.driver,
            },
          ]}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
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
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const usedTokens = formatContextWindowTokens(usage.usedTokens, formattingLocale);
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title={gt`Context window`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        <UsageRow
          label={gt({ context: "context window row label" })`Context`}
          fill={used}
          tone={used === null ? null : used >= 90 ? "error" : used >= 80 ? "warning" : null}
          tick={tick}
          muted
          value={
            maxTokens !== null
              ? `${usedTokens} / ${formatContextWindowTokens(maxTokens, formattingLocale)}`
              : usedTokens
          }
          ariaValue={used !== null ? gt`${{ used }}% used` : gt`${{ usedTokens }} tokens used`}
          tooltip={
            <>
              <span className="text-foreground">
                {used !== null
                  ? gt`Context: ${{ used }}% used`
                  : gt`Context: ${{ usedTokens }} tokens used`}
              </span>
              {maxTokens !== null ? (
                <span className="text-muted-foreground">
                  {gt`${{ used: usage.usedTokens.toLocaleString(locale) }} of ${{ max: maxTokens.toLocaleString(locale) }} tokens`}
                </span>
              ) : null}
              {threshold !== null && threshold > 0 ? (
                <span className="text-muted-foreground">
                  {formatContextWindowCompactionMessage(threshold, m)}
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
  label,
  now,
  tick,
  gridRow,
  expanded,
  grouped = false,
  accountLabel,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly label: string;
  readonly now: number;
  /** Even pace: the share of the window's time still left, against the quota left. */
  readonly tick?: number | null;
  readonly gridRow?: number | undefined;
  /** Whether the group's history is open, when the group toggles it. */
  readonly expanded?: boolean | undefined;
  readonly grouped?: boolean;
  readonly accountLabel?: string;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const paceOptions = usePaceOptions();
  const left = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const pace = paceOf(window, now, paceOptions);
  const timeLeft = paceRemainingPercent(window, now, paceOptions);
  const tickLeft = tick === undefined ? timeLeft : tick;
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const details = [
    accountLabel || null,
    pace && timeLeft !== null
      ? `${m(PACE_LABEL[pace])} · ${gt`${{ timeLeft }}% of the window left`}`
      : null,
    window.resetsAt && resetsAt > now
      ? gt`Resets in ${{ duration: formatDuration(resetsAt - now, m) }} · ${{ time: formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m) }}`
      : null,
  ].filter((detail) => detail !== null);
  return (
    <UsageRow
      label={label}
      fill={displayed}
      tone={limitTone(left)}
      tick={tickLeft === null ? null : usageLimitDisplayPercent(tickLeft, showUsed)}
      {...(gridRow === undefined ? {} : { gridRow })}
      value={`${displayed}%`}
      ariaValue={showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left }}% left`}
      description={details}
      opensUsage={!grouped}
      tooltip={
        <>
          <span className="text-foreground">
            {showUsed
              ? gt`${{ label: window.label }}: ${{ used: displayed }}% used`
              : gt`${{ label: window.label }}: ${{ left }}% left`}
          </span>
          {details.map((detail) => (
            <span key={detail} className="text-muted-foreground">
              {detail}
            </span>
          ))}
          {expanded !== undefined ? (
            <span className="text-muted-foreground">
              {expanded ? gt`Click to hide history` : gt`Click to show history`}
            </span>
          ) : null}
        </>
      }
      grouped={grouped}
    />
  );
}

function PoolRow({ window, now }: { readonly window: LimitPoolWindow; readonly now: number }) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const left = window.remainingPercent;
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const accounts = window.members.length;
  const from = poolSources(window);
  const sourceLabels = [...from.hubs, ...(from.signedIn ? [gt`Signed-in accounts`] : [])];
  const next = nextPoolReset(window, now);
  const resetsAt = next?.member.window.resetsAt;
  const reset =
    next && resetsAt
      ? {
          duration: formatDuration(next.at - now, m),
          time: formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m),
        }
      : null;
  const details = [
    window.pace ? m(PACE_LABEL[window.pace]) : null,
    next && reset
      ? accounts > 1
        ? gt`+${{ percent: next.restoresPercent }}% in ${{ duration: reset.duration }} · ${{ time: reset.time }}`
        : gt`Resets in ${{ duration: reset.duration }} · ${{ time: reset.time }}`
      : null,
    sourceLabels.length > 0 ? gt`From ${{ sources: sourceLabels.join(", ") }}` : null,
  ].filter((detail) => detail !== null);
  return (
    <UsageRow
      label={window.label}
      fill={displayed}
      tone={limitTone(left)}
      tick={
        window.paceRemainingPercent === null
          ? null
          : usageLimitDisplayPercent(window.paceRemainingPercent, showUsed)
      }
      value={`${displayed}%`}
      ariaValue={showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left }}% left`}
      description={details}
      opensUsage
      tooltip={
        <>
          <span className="text-foreground">
            {showUsed
              ? accounts > 1
                ? gt`${{ label: window.label }}: ${{ used: displayed }}% used across ${{ accounts }} accounts`
                : gt`${{ label: window.label }}: ${{ used: displayed }}% used`
              : accounts > 1
                ? gt`${{ label: window.label }}: ${{ left }}% left across ${{ accounts }} accounts`
                : gt`${{ label: window.label }}: ${{ left }}% left`}
          </span>
          {details.map((detail) => (
            <span key={detail} className="text-muted-foreground">
              {detail}
            </span>
          ))}
        </>
      }
    />
  );
}

/** One label, hairline, and value row; the whole row opens the details tooltip. With `opensUsage` it links to the usage page. */
export function UsageRow({
  label,
  fill,
  tone,
  tick = null,
  value,
  ariaValue = value,
  description = [],
  tooltip,
  muted = false,
  grouped = false,
  gridRow,
  opensUsage = false,
}: {
  readonly label: string;
  /** Bar fill from 0 to 100. Null hides the bar. */
  readonly fill: number | null;
  readonly tone: UsageTone;
  /** A marker on the bar, from 0 to 100. */
  readonly tick?: number | null;
  readonly value: string;
  readonly ariaValue?: string;
  /** Tooltip details a screen reader announces after the row's name. */
  readonly description?: readonly string[];
  readonly tooltip: ReactNode;
  readonly muted?: boolean;
  /** Inside a group button, which takes the focus, hover and clicks. */
  readonly grouped?: boolean;
  readonly gridRow?: number;
  readonly opensUsage?: boolean;
}) {
  const gt = useGT();
  const descriptionId = useId();
  const rowProps = {
    "aria-label": gt`${{ label }}: ${{ value: ariaValue }}`,
    "aria-describedby": description.length > 0 ? descriptionId : undefined,
    style: gridRow !== undefined ? { gridRow, gridColumn: "1 / -1" } : undefined,
    className: cn(
      "col-span-3 grid h-6 grid-cols-subgrid items-center rounded-lg px-2.5 outline-none",
      grouped
        ? "cursor-pointer"
        : "hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]",
      !grouped &&
        (opensUsage
          ? "group cursor-pointer active:bg-black/[0.06] dark:active:bg-white/[0.12]"
          : "cursor-default"),
    ),
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          grouped ? (
            <div {...rowProps} />
          ) : opensUsage ? (
            <Link to="/usage" {...rowProps} />
          ) : (
            <div tabIndex={0} {...rowProps} />
          )
        }
      >
        <span className="max-w-28 truncate text-muted-foreground group-hover:text-foreground">
          {label}
        </span>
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
                className="absolute -top-[3px] h-[9px] w-px -translate-x-1/2 bg-foreground/75"
                style={{ left: `clamp(0.5px, ${tick}%, calc(100% - 0.5px))` }}
              />
            ) : null}
          </span>
        ) : null}
        <span
          className={cn(
            // Text-only rows span the bar column so they never widen the shared value column.
            "text-end font-medium whitespace-nowrap tabular-nums",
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
        {description.length > 0 ? (
          <span id={descriptionId} hidden>
            {description.join(". ")}
          </span>
        ) : null}
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">
          {tooltip}
          {opensUsage ? <span className="text-muted-foreground">{gt`Open usage`}</span> : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
