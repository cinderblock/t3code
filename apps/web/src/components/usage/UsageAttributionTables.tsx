import type {
  MergedAttribution,
  PeriodUsage,
  ProjectUsageTotals,
  ScheduledTaskUsageTotals,
} from "@t3tools/shared/usageMerge";
import { formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale, Var } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";

type Metric = "tokens" | "cost";

const metricValue = (usage: PeriodUsage, metric: Metric) =>
  metric === "tokens" ? usage.totalTokens : usage.costUsd;

const metricShare = (usage: { costShare: number; tokenShare: number }, metric: Metric) =>
  metric === "tokens" ? usage.tokenShare : usage.costShare;

/** One bar per period on the row's own scale, so a spike in a small project still shows. */
function UsageTrend({
  periods,
  byPeriod,
  metric,
  name,
}: {
  readonly periods: readonly string[];
  readonly byPeriod: ReadonlyMap<string, PeriodUsage>;
  readonly metric: Metric;
  readonly name: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const values = periods.map((period) => {
    const usage = byPeriod.get(period);
    return usage === undefined ? 0 : metricValue(usage, metric);
  });
  const peak = Math.max(0, ...values);
  if (peak <= 0 || values.length === 0) return null;
  const width = 96;
  const height = 20;
  const step = width / values.length;
  const barWidth = Math.max(1, step - (values.length > 48 ? 0.5 : 1.5));
  return (
    <svg
      role="img"
      aria-label={gt("{name} over the period, peaking at {peak}", {
        name,
        peak: metric === "tokens" ? formatTokens(peak) : formatUsd(peak, locale),
      })}
      viewBox={`0 0 ${width} ${height}`}
      className="h-5 w-24 text-foreground/70"
      preserveAspectRatio="none"
    >
      {values.map((value, index) =>
        value <= 0 ? null : (
          <rect
            key={periods[index]}
            x={index * step}
            y={height - Math.max(1, (value / peak) * height)}
            width={barWidth}
            height={Math.max(1, (value / peak) * height)}
            rx={Math.min(1, barWidth / 2)}
            fill="currentColor"
          />
        ),
      )}
    </svg>
  );
}

function ShareRow({
  index,
  name,
  detail,
  value,
  peak,
  share,
  usage,
  trend,
  figures,
}: {
  readonly index: number;
  readonly name: ReactNode;
  readonly detail: ReactNode;
  readonly value: number;
  readonly peak: number;
  readonly share: number;
  readonly usage: PeriodUsage;
  readonly trend: ReactNode;
  readonly figures: string;
}) {
  const locale = useLocale();
  return (
    <tr className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums transition-colors hover:bg-muted/50">
      <td className="py-2.5 pr-3 pl-2 text-left align-top text-xs">{index + 1}</td>
      <td className="max-w-0 py-2.5 text-left whitespace-normal">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-foreground">
          {name}
        </div>
        {detail === null ? null : (
          <div className="truncate text-xs text-muted-foreground">{detail}</div>
        )}
        {value > 0 && peak > 0 ? (
          <div aria-hidden className={cn("mt-1.5 h-0.5 max-w-48", figures)}>
            <div
              className="h-full rounded-full bg-foreground/60"
              style={{ width: `max(0.5rem, ${(value / peak) * 100}%)` }}
            />
          </div>
        ) : null}
      </td>
      <td className={cn("hidden py-2.5 pl-6 align-middle md:table-cell", figures)}>{trend}</td>
      <td className={cn("py-2.5 pl-6 text-foreground", figures)}>
        {formatUsd(usage.costUsd, locale)}
      </td>
      <td className={cn("hidden py-2.5 pl-6 sm:table-cell", figures)}>{formatPercent(share)}</td>
      <td className={cn("py-2.5 pr-2 pl-6", figures)}>{formatTokens(usage.totalTokens)}</td>
    </tr>
  );
}

function TableHead({ subject }: { readonly subject: ReactNode }) {
  return (
    <thead>
      <tr className="border-b border-border text-right text-xs text-muted-foreground">
        <th className="py-2 pr-3 pl-2 text-left font-normal">#</th>
        <th className="w-full py-2 text-left font-normal">{subject}</th>
        <th className="hidden py-2 pl-6 text-left font-normal md:table-cell">
          <T context="column heading, usage over the selected period">Trend</T>
        </th>
        <th className="py-2 pl-6 font-normal">
          <T>Cost</T>
        </th>
        <th className="hidden py-2 pl-6 font-normal sm:table-cell">
          <T context="column heading, percentage of all usage in the period">Of usage</T>
        </th>
        <th className="py-2 pr-2 pl-6 font-normal">
          <T>Tokens</T>
        </th>
      </tr>
    </thead>
  );
}

function EmptyRow({ children }: { readonly children: ReactNode }) {
  return (
    <tr>
      <td colSpan={6} className="py-6 text-center text-muted-foreground">
        {children}
      </td>
    </tr>
  );
}

export function MissingAttributionNotice({ labels }: { readonly labels: readonly string[] }) {
  const gt = useGT();
  if (labels.length === 0) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {gt(
        "Not split by project: {environments}. Their server is older or could not read its threads.",
        { environments: labels.join(", ") },
      )}
    </p>
  );
}

function ProjectName({
  project,
  showEnvironment,
}: {
  readonly project: ProjectUsageTotals;
  readonly showEnvironment: boolean;
}) {
  const gt = useGT();
  const environment =
    showEnvironment && project.environmentLabel !== null ? (
      <span className="text-xs text-muted-foreground">{project.environmentLabel}</span>
    ) : null;
  if (project.kind === "unknown") {
    return (
      <span className="text-muted-foreground">
        <T>Unknown project</T>
      </span>
    );
  }
  if (project.kind === "directory") {
    return (
      <>
        <span className="truncate">{lastPathSegment(project.path ?? "")}</span>
        <Badge variant="outline" size="sm">
          {gt("Outside projects")}
        </Badge>
        {environment}
      </>
    );
  }
  return (
    <>
      <span className="truncate">{project.title ?? gt("Removed project")}</span>
      {project.deleted ? (
        <Badge variant="outline" size="sm">
          {gt("Deleted", { $context: "project state" })}
        </Badge>
      ) : null}
      {environment}
    </>
  );
}

function lastPathSegment(path: string) {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) ?? path;
}

export function ProjectUsageTable({
  attribution,
  metric,
  periods,
  loadingFigures,
}: {
  readonly attribution: MergedAttribution;
  readonly metric: Metric;
  readonly periods: readonly string[];
  readonly loadingFigures: string;
}) {
  const gt = useGT();
  const projects = attribution.projects.toSorted(
    (a, b) => metricValue(b, metric) - metricValue(a, metric),
  );
  const peak = Math.max(0, ...projects.map((project) => metricValue(project, metric)));
  const showEnvironment =
    new Set(projects.flatMap((project) => project.environmentId ?? [])).size > 1;
  return (
    <table className="w-full table-fixed text-sm">
      <colgroup>
        <col className="w-10" />
        <col />
        <col className="hidden w-30 md:table-column" />
        <col className="w-24" />
        <col className="hidden w-22 sm:table-column" />
        <col className="w-20" />
      </colgroup>
      <TableHead subject={<T>Project</T>} />
      <tbody>
        {projects.length === 0 ? (
          <EmptyRow>
            <T>No activity in this window.</T>
          </EmptyRow>
        ) : (
          projects.map((project, index) => {
            const scheduledShare =
              project.totalTokens === 0 ? 0 : project.scheduled.totalTokens / project.totalTokens;
            const detail =
              project.kind === "unknown" ? (
                <T>Sessions that recorded no working directory</T>
              ) : scheduledShare > 0 ? (
                gt("{share} from scheduled tasks · {path}", {
                  share: formatPercent(scheduledShare),
                  path: project.path ?? "",
                })
              ) : (
                project.path
              );
            const value = metricValue(project, metric);
            return (
              <ShareRow
                key={project.key}
                index={index}
                name={<ProjectName project={project} showEnvironment={showEnvironment} />}
                detail={detail}
                value={value}
                peak={peak}
                share={metricShare(project, metric)}
                usage={project}
                figures={loadingFigures}
                trend={
                  <UsageTrend
                    periods={periods}
                    byPeriod={project.byPeriod}
                    metric={metric}
                    name={project.title ?? project.path ?? gt("Unknown project")}
                  />
                }
              />
            );
          })
        )}
      </tbody>
    </table>
  );
}

export function ScheduledTaskUsageTable({
  attribution,
  metric,
  periods,
  loadingFigures,
}: {
  readonly attribution: MergedAttribution;
  readonly metric: Metric;
  readonly periods: readonly string[];
  readonly loadingFigures: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const tasks = attribution.scheduledTasks.toSorted(
    (a, b) => metricValue(b, metric) - metricValue(a, metric),
  );
  const peak = Math.max(0, ...tasks.map((task) => metricValue(task, metric)));
  const showEnvironment = new Set(tasks.map((task) => task.environmentId)).size > 1;
  const total = attribution.scheduledTotal;
  return (
    <div className="flex flex-col gap-3">
      <p className={cn("text-sm text-muted-foreground", loadingFigures)}>
        <T>
          All scheduled tasks: <Var>{formatTokens(total.totalTokens)}</Var> tokens ·{" "}
          <Var>{formatUsd(total.costUsd, locale)}</Var> ·{" "}
          <Var>{formatPercent(metricShare(total, metric))}</Var> of usage
        </T>
      </p>
      <table className="w-full table-fixed text-sm">
        <colgroup>
          <col className="w-10" />
          <col />
          <col className="hidden w-30 md:table-column" />
          <col className="w-24" />
          <col className="hidden w-22 sm:table-column" />
          <col className="w-20" />
        </colgroup>
        <TableHead subject={<T>Scheduled task</T>} />
        <tbody>
          {tasks.length === 0 ? (
            <EmptyRow>
              <T>No scheduled task ran in this window.</T>
            </EmptyRow>
          ) : (
            tasks.map((task, index) => (
              <ShareRow
                key={task.key}
                index={index}
                name={<ScheduledTaskName task={task} showEnvironment={showEnvironment} />}
                detail={task.projectTitle}
                value={metricValue(task, metric)}
                peak={peak}
                share={metricShare(task, metric)}
                usage={task}
                figures={loadingFigures}
                trend={
                  <UsageTrend
                    periods={periods}
                    byPeriod={task.byPeriod}
                    metric={metric}
                    name={task.title ?? gt("Deleted scheduled task")}
                  />
                }
              />
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function ScheduledTaskName({
  task,
  showEnvironment,
}: {
  readonly task: ScheduledTaskUsageTotals;
  readonly showEnvironment: boolean;
}) {
  return (
    <>
      <span className="truncate">
        {task.title ?? (
          <span className="text-muted-foreground">
            <T>Deleted scheduled task</T>
          </span>
        )}
      </span>
      {showEnvironment ? (
        <span className="text-xs text-muted-foreground">{task.environmentLabel}</span>
      ) : null}
    </>
  );
}
