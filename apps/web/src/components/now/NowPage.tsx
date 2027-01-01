import {
  formatCompactRelativeElapsed,
  formatRelativeTimeLabel,
  relativeTimeElapsedMs,
} from "@t3tools/client-runtime/relative-time";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { CircleCheckIcon } from "lucide-react";
import type { ReactNode } from "react";

import { isElectron } from "../../env";
import type { MessageResolver } from "../../i18n/messages";
import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useDelegatedUnderParent, useProjects, useQuietThreadShells } from "../../state/entities";
import { useLabelChoices } from "../../threadFocus";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import { Badge } from "../ui/badge";
import { SidebarInset } from "../ui/sidebar";
import { Toggle } from "../ui/toggle";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  buildNowSummary,
  NOW_SECTIONS,
  type NowEntry,
  type NowReason,
  type NowSection,
} from "./nowSummary.logic";
import { NowThreadRequests } from "./NowThreadRequests";

const SECTION_TITLE: Record<NowSection, string | Msg> = {
  "needs-you": msg("Needs you"),
  unread: msg("New since you looked"),
  working: msg({ context: "section of threads an agent is working on" })`Working`,
  waiting: msg("Waiting on other threads"),
  snoozed: msg({ context: "section of snoozed threads" })`Snoozed`,
};

type BadgeVariant = "warning" | "info" | "success" | "error" | "secondary" | "outline";

const REASON_BADGE: Record<
  NowReason,
  { readonly label: string | Msg; readonly variant: BadgeVariant }
> = {
  approval: { label: msg({ context: "thread status badge" })`Approval`, variant: "warning" },
  question: { label: msg({ context: "thread status badge" })`Question`, variant: "info" },
  guest: { label: msg("Guest request"), variant: "info" },
  plan: { label: msg("Plan ready"), variant: "info" },
  done: { label: msg({ context: "thread status badge" })`Done`, variant: "success" },
  failed: { label: msg({ context: "thread status badge" })`Failed`, variant: "error" },
  limited: { label: msg({ context: "thread status badge" })`Usage limit`, variant: "warning" },
  woke: { label: msg({ context: "thread status badge" })`Woke`, variant: "secondary" },
  working: { label: msg({ context: "thread status badge" })`Working`, variant: "outline" },
  waiting: { label: msg({ context: "thread status badge" })`Blocked`, variant: "outline" },
  snoozed: { label: msg({ context: "thread status badge" })`Snoozed`, variant: "outline" },
};

function entryTime(
  entry: NowEntry,
  nowMs: number,
  timestampFormat: Parameters<typeof formatUpcomingTimestamp>[1],
  resolve: MessageResolver,
): string {
  if (entry.since === null) return "";
  switch (entry.reason) {
    case "working": {
      const elapsedMs = relativeTimeElapsedMs(entry.since, nowMs);
      if (!elapsedMs) return formatRelativeTimeLabel(entry.since, resolve, nowMs);
      return resolve(msg`for ${{ duration: formatCompactRelativeElapsed(elapsedMs, resolve) }}`);
    }
    case "snoozed":
      return resolve(
        msg`until ${{ time: formatUpcomingTimestamp(entry.since, timestampFormat, nowMs) }}`,
      );
    default:
      return formatRelativeTimeLabel(entry.since, resolve, nowMs);
  }
}

function NowRow(props: {
  readonly entry: NowEntry;
  readonly projectTitle: string | null;
  readonly time: string;
  readonly children?: ReactNode;
}) {
  const { entry } = props;
  const m = useMessages();
  const badge = REASON_BADGE[entry.reason];
  return (
    <li className="rounded-lg border border-border bg-card">
      <Link
        to="/$environmentId/$threadId"
        params={{ environmentId: entry.thread.environmentId, threadId: entry.thread.id }}
        className="flex min-h-12 flex-col gap-1 px-3 py-2.5 hover:bg-accent/50"
      >
        <span className="flex items-start gap-2">
          <span className="min-w-0 flex-1 text-sm font-medium leading-snug break-words">
            {entry.thread.title}
          </span>
          <Badge variant={badge.variant} className="shrink-0">
            {m(badge.label)}
          </Badge>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {props.projectTitle !== null ? (
            <span className="min-w-0 truncate">{props.projectTitle}</span>
          ) : null}
          {props.projectTitle !== null && props.time ? <span aria-hidden>·</span> : null}
          {props.time ? <span className="shrink-0">{props.time}</span> : null}
        </span>
      </Link>
      {props.children}
    </li>
  );
}

function LabelFilter(props: {
  readonly labels: ReadonlyArray<string>;
  readonly counts: ReadonlyMap<string, number>;
  readonly selected: string | null;
  readonly onSelect: (label: string | null) => void;
}) {
  const gt = useGT();
  if (props.labels.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={gt`Show one label`}
      className="flex flex-wrap items-center gap-0.5 self-start rounded-lg bg-muted p-0.5"
    >
      <Toggle
        variant="segmented"
        size="segmented"
        pressed={props.selected === null}
        onPressedChange={(pressed) => {
          if (pressed) props.onSelect(null);
        }}
      >
        <T>All</T>
      </Toggle>
      {props.labels.map((label) => {
        const count = props.counts.get(label) ?? 0;
        return (
          <Toggle
            key={label}
            variant="segmented"
            size="segmented"
            className="min-w-0 max-w-full"
            pressed={props.selected === label}
            aria-label={count > 0 ? gt`${{ label }}, ${{ count }} need a look` : label}
            onPressedChange={(pressed) => props.onSelect(pressed ? label : null)}
          >
            <span className="truncate">{label}</span>
            {count > 0 ? <span className="text-muted-foreground tabular-nums">{count}</span> : null}
          </Toggle>
        );
      })}
    </div>
  );
}

export function NowPage(props: {
  readonly label: string | null;
  readonly onLabelChange: (label: string | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const threads = useQuietThreadShells();
  const projects = useProjects();
  const delegatedUnderParent = useDelegatedUnderParent();
  const localLastVisitedAt = useUiStateStore((store) => store.threadLastVisitedAtById);
  const labelChoices = useLabelChoices();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  // The minute tick is a UTC ISO string cut to minutes.
  const now = `${useNowMinute()}:00.000Z`;
  const nowMs = Date.parse(now);
  const summary = buildNowSummary({
    threads,
    projects,
    delegatedUnderParent,
    localLastVisitedAt,
    label: props.label,
    now,
  });
  const projectTitles = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project.title] as const),
  );
  const counts = new Map(summary.labels.map((entry) => [entry.label, entry.attention] as const));
  const nothingNeedsYou = summary.sections["needs-you"].length === 0;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <h1 className="text-sm font-medium">
            <T>Now</T>
          </h1>
          {summary.attention > 0 ? (
            <Badge
              variant="warning"
              aria-label={gt`${{ count: summary.attention }} threads need a look`}
            >
              {summary.attention}
            </Badge>
          ) : null}
        </WorkspacePageHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer className="gap-5 px-4 pt-4">
            <LabelFilter
              labels={labelChoices}
              counts={counts}
              selected={props.label}
              onSelect={props.onLabelChange}
            />
            {NOW_SECTIONS.map((section) => {
              const entries = summary.sections[section];
              if (entries.length === 0 && section !== "needs-you") return null;
              return (
                <section key={section} aria-labelledby={`now-${section}`}>
                  <h2
                    id={`now-${section}`}
                    className="mb-2 flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"
                  >
                    {m(SECTION_TITLE[section])}
                    <span className="tabular-nums">{entries.length}</span>
                  </h2>
                  {nothingNeedsYou && section === "needs-you" ? (
                    <p className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-sm text-muted-foreground">
                      <CircleCheckIcon className="size-4 shrink-0 text-success" aria-hidden />
                      <T>Nothing needs you. No approvals or questions are waiting.</T>
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {entries.map((entry) => (
                        <NowRow
                          key={entry.key}
                          entry={entry}
                          projectTitle={
                            projectTitles.get(
                              `${entry.thread.environmentId}:${entry.thread.projectId}`,
                            ) ?? null
                          }
                          time={entryTime(entry, nowMs, timestampFormat, m)}
                        >
                          {entry.reason === "approval" || entry.reason === "question" ? (
                            <NowThreadRequests entry={entry} />
                          ) : null}
                        </NowRow>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}
