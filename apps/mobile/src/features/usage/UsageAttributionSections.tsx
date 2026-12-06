import type {
  MergedAttribution,
  PeriodUsage,
  ProjectUsageTotals,
  ScheduledTaskUsageTotals,
} from "@t3tools/shared/usageMerge";
import { formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { T, useGT, Var } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { cn } from "../../lib/cn";
import { SettingsSection } from "../settings/components/SettingsSection";
import type { UsageChartMetric } from "./usageChartData";

// A long tail of small projects buries the ones worth chasing; the rest is one tap away.
const COLLAPSED_ROWS = 8;
const TREND_WIDTH = 72;
const TREND_HEIGHT = 18;

const metricValue = (usage: PeriodUsage, metric: UsageChartMetric) =>
  metric === "tokens" ? usage.totalTokens : usage.costUsd;

const metricShare = (
  usage: { readonly costShare: number; readonly tokenShare: number },
  metric: UsageChartMetric,
) => (metric === "tokens" ? usage.tokenShare : usage.costShare);

const formatMetric = (value: number, metric: UsageChartMetric) =>
  metric === "tokens" ? formatTokens(value) : formatUsd(value);

/** One bar per period on the row's own scale, so a spike in a small project still shows. */
function UsageTrend(props: {
  readonly periods: readonly string[];
  readonly byPeriod: ReadonlyMap<string, PeriodUsage>;
  readonly metric: UsageChartMetric;
  readonly name: string;
}) {
  const gt = useGT();
  const values = props.periods.map((period) => {
    const usage = props.byPeriod.get(period);
    return usage === undefined ? 0 : metricValue(usage, props.metric);
  });
  const peak = Math.max(0, ...values);
  if (peak <= 0) return null;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={gt("{name} over the period, peaking at {peak}", {
        name: props.name,
        peak: formatMetric(peak, props.metric),
      })}
      className="flex-row items-end"
      style={{ width: TREND_WIDTH, height: TREND_HEIGHT, gap: values.length > 48 ? 0 : 1 }}
    >
      {values.map((value, index) => (
        <View
          key={props.periods[index]}
          className={value > 0 ? "flex-1 rounded-[1px] bg-foreground-muted" : "flex-1"}
          style={{ height: value > 0 ? Math.max(1, (value / peak) * TREND_HEIGHT) : 0 }}
        />
      ))}
    </View>
  );
}

function ShareRow(props: {
  readonly first: boolean;
  readonly name: ReactNode;
  readonly detail: string | null;
  readonly usage: PeriodUsage;
  readonly share: number;
  readonly metric: UsageChartMetric;
  readonly peak: number;
  readonly trend: ReactNode;
}) {
  const gt = useGT();
  const value = metricValue(props.usage, props.metric);
  return (
    <View className={cn("gap-1.5 px-4 py-3", !props.first && "border-t border-border-subtle")}>
      <View className="flex-row items-center gap-3">
        <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
          {props.name}
        </View>
        {props.trend}
        <Text className="text-base tabular-nums text-foreground">
          {formatMetric(value, props.metric)}
        </Text>
      </View>
      <Text className="text-sm tabular-nums text-foreground-muted" numberOfLines={1}>
        {props.metric === "tokens"
          ? gt("{share} of usage · {cost}", {
              share: formatPercent(props.share),
              cost: formatUsd(props.usage.costUsd),
            })
          : gt("{share} of usage · {tokens} tokens", {
              share: formatPercent(props.share),
              tokens: formatTokens(props.usage.totalTokens),
            })}
        {props.detail === null ? null : ` · ${props.detail}`}
      </Text>
      {value > 0 && props.peak > 0 ? (
        <View className="h-0.5 flex-row overflow-hidden rounded-full">
          <View
            className="h-full rounded-full bg-foreground-muted"
            style={{ flex: Math.max(0.02, value / props.peak) }}
          />
          <View style={{ flex: 1 - Math.max(0.02, value / props.peak) }} />
        </View>
      ) : null}
    </View>
  );
}

function Badge(props: { readonly children: string }) {
  return (
    <View className="rounded-md border border-border-subtle px-1.5">
      <Text className="text-xs text-foreground-muted">{props.children}</Text>
    </View>
  );
}

function ShowAllRow(props: { readonly count: number; readonly onPress: () => void }) {
  const gt = useGT();
  return (
    <View className="border-t border-border-subtle">
      <ListActionRow
        label={gt("{count, plural, one {Show all {count}} other {Show all {count}}}", {
          count: props.count,
        })}
        onPress={props.onPress}
      />
    </View>
  );
}

export function MissingAttributionNotice(props: { readonly labels: readonly string[] }) {
  const gt = useGT();
  if (props.labels.length === 0) return null;
  return (
    <Text className="text-sm text-foreground-muted">
      {gt(
        "Not split by project: {environments}. Their server is older or could not read its threads.",
        { environments: props.labels.join(", ") },
      )}
    </Text>
  );
}

function lastPathSegment(path: string) {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function ProjectName(props: {
  readonly project: ProjectUsageTotals;
  readonly showEnvironment: boolean;
}) {
  const gt = useGT();
  const { project } = props;
  const environment =
    props.showEnvironment && project.environmentLabel !== null ? (
      <Text className="text-xs text-foreground-muted">{project.environmentLabel}</Text>
    ) : null;
  if (project.kind === "unknown") {
    return (
      <Text className="text-base text-foreground-muted">
        <T>Unknown project</T>
      </Text>
    );
  }
  if (project.kind === "directory") {
    return (
      <>
        <Text className="shrink text-base text-foreground" numberOfLines={1}>
          {lastPathSegment(project.path ?? "")}
        </Text>
        <Badge>{gt("Outside projects")}</Badge>
        {environment}
      </>
    );
  }
  return (
    <>
      <Text className="shrink text-base text-foreground" numberOfLines={1}>
        {project.title ?? gt("Removed project")}
      </Text>
      {project.deleted ? <Badge>{gt("Deleted", { $context: "project state" })}</Badge> : null}
      {environment}
    </>
  );
}

export function ProjectUsageSection(props: {
  readonly attribution: MergedAttribution;
  readonly metric: UsageChartMetric;
  readonly periods: readonly string[];
}) {
  const gt = useGT();
  const [showAll, setShowAll] = useState(false);
  const { metric } = props;
  // Hermes lacks toSorted.
  const projects = [...props.attribution.projects].sort(
    (a, b) => metricValue(b, metric) - metricValue(a, metric),
  );
  if (projects.length === 0) return null;
  const shown = showAll ? projects : projects.slice(0, COLLAPSED_ROWS);
  const peak = Math.max(0, ...projects.map((project) => metricValue(project, metric)));
  const showEnvironment =
    new Set(projects.flatMap((project) => project.environmentId ?? [])).size > 1;
  return (
    <SettingsSection title={gt("By project")}>
      {shown.map((project, index) => {
        const scheduledShare =
          project.totalTokens === 0 ? 0 : project.scheduled.totalTokens / project.totalTokens;
        const detail =
          project.kind === "unknown"
            ? gt("Sessions that recorded no working directory")
            : scheduledShare > 0
              ? gt("{share} from scheduled tasks · {path}", {
                  share: formatPercent(scheduledShare),
                  path: project.path ?? "",
                })
              : project.path;
        return (
          <ShareRow
            key={project.key}
            first={index === 0}
            name={<ProjectName project={project} showEnvironment={showEnvironment} />}
            detail={detail}
            usage={project}
            share={metricShare(project, metric)}
            metric={metric}
            peak={peak}
            trend={
              <UsageTrend
                periods={props.periods}
                byPeriod={project.byPeriod}
                metric={metric}
                name={project.title ?? project.path ?? gt("Unknown project")}
              />
            }
          />
        );
      })}
      {projects.length > shown.length ? (
        <ShowAllRow count={projects.length} onPress={() => setShowAll(true)} />
      ) : null}
    </SettingsSection>
  );
}

function ScheduledTaskName(props: {
  readonly task: ScheduledTaskUsageTotals;
  readonly showEnvironment: boolean;
}) {
  return (
    <>
      <Text
        className={cn(
          "shrink text-base",
          props.task.title === null ? "text-foreground-muted" : "text-foreground",
        )}
        numberOfLines={1}
      >
        {props.task.title ?? <T>Deleted scheduled task</T>}
      </Text>
      {props.showEnvironment ? (
        <Text className="text-xs text-foreground-muted">{props.task.environmentLabel}</Text>
      ) : null}
    </>
  );
}

export function ScheduledTaskUsageSection(props: {
  readonly attribution: MergedAttribution;
  readonly metric: UsageChartMetric;
  readonly periods: readonly string[];
}) {
  const gt = useGT();
  const [showAll, setShowAll] = useState(false);
  const { metric } = props;
  const tasks = [...props.attribution.scheduledTasks].sort(
    (a, b) => metricValue(b, metric) - metricValue(a, metric),
  );
  if (tasks.length === 0) return null;
  const shown = showAll ? tasks : tasks.slice(0, COLLAPSED_ROWS);
  const peak = Math.max(0, ...tasks.map((task) => metricValue(task, metric)));
  const showEnvironment = new Set(tasks.map((task) => task.environmentId)).size > 1;
  const total = props.attribution.scheduledTotal;
  return (
    <SettingsSection
      title={gt("Scheduled tasks")}
      trailing={
        <Text className="text-sm tabular-nums text-foreground-muted">
          <T>
            <Var>{formatPercent(metricShare(total, metric))}</Var> of usage
          </T>
        </Text>
      }
    >
      <View className="px-4 py-3">
        <Text className="text-sm tabular-nums text-foreground-muted">
          <T>
            All scheduled tasks: <Var>{formatTokens(total.totalTokens)}</Var> tokens ·{" "}
            <Var>{formatUsd(total.costUsd)}</Var>
          </T>
        </Text>
      </View>
      {shown.map((task) => (
        <ShareRow
          key={task.key}
          first={false}
          name={<ScheduledTaskName task={task} showEnvironment={showEnvironment} />}
          detail={task.projectTitle}
          usage={task}
          share={metricShare(task, metric)}
          metric={metric}
          peak={peak}
          trend={
            <UsageTrend
              periods={props.periods}
              byPeriod={task.byPeriod}
              metric={metric}
              name={task.title ?? gt("Deleted scheduled task")}
            />
          }
        />
      ))}
      {tasks.length > shown.length ? (
        <ShowAllRow count={tasks.length} onPress={() => setShowAll(true)} />
      ) : null}
    </SettingsSection>
  );
}
