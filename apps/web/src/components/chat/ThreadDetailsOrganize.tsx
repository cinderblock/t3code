import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { inboxPriorityGroup } from "@t3tools/client-runtime/state/thread-inbox";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ClockIcon, Link2Icon, XIcon } from "lucide-react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useThreadActions } from "../../hooks/useThreadActions";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useServerConfigs, useThreadShell, useThreadShells } from "../../state/entities";
import { useEnvironmentsWithScope } from "../../state/session";
import { requestThreadBlock } from "../BlockThreadDialog";
import { LabelsEditor, useProjectGroupLabels } from "../LabelsEditor";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "./threadDetailsPanelStyles";

const PRIORITY_BY_GROUP = { high: 1, normal: null, low: -1 } as const;
const NO_LABELS: ReadonlyArray<string> = [];

function reportFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : String(error),
    }),
  );
}

function RowLabel(props: { readonly children: string }) {
  return (
    <span className="w-16 shrink-0 text-2xs font-medium text-muted-foreground">
      {props.children}
    </span>
  );
}

/** One related thread, opened in this chat on click. */
function RelatedThreadRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly hint: string | null;
  readonly onRemove?: (() => void) | undefined;
  readonly removeLabel?: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const thread = useThreadShell(ref);
  return (
    <li className="flex h-8 items-center gap-1 rounded-lg">
      <ThreadDetailsControl
        size="sm"
        variant="ghost"
        part="row"
        className="flex-1"
        onClick={() =>
          void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) })
        }
      >
        <Link2Icon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
        <span className="min-w-0 flex-1 truncate text-left">
          {thread?.title ?? gt`Another thread`}
        </span>
        {props.hint ? (
          <span className="shrink-0 text-2xs text-muted-foreground">{props.hint}</span>
        ) : null}
      </ThreadDetailsControl>
      {props.onRemove ? (
        <ThreadDetailsControl
          size="icon-xs"
          variant="ghost"
          part="icon"
          aria-label={props.removeLabel}
          onClick={props.onRemove}
        >
          <XIcon className="size-3.5" />
        </ThreadDetailsControl>
      ) : null}
    </li>
  );
}

/**
 * Priority, what this thread waits on and blocks, and its own and its project's labels. On a
 * draft, priority and thread labels are kept on the draft and sent when it becomes a thread.
 */
export function ThreadDetailsOrganize(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly draftId?: DraftId | undefined;
  readonly showPriority: boolean;
  readonly showDependencies: boolean;
  readonly showLabels: boolean;
}) {
  const gt = useGT();
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const isDraft = props.draftId !== undefined;
  const thread = useThreadShell(isDraft ? null : ref);
  const draftOrganize = useComposerDraftStore((store) =>
    props.draftId === undefined ? undefined : store.getDraftSession(props.draftId)?.organize,
  );
  const setDraftThreadOrganize = useComposerDraftStore((store) => store.setDraftThreadOrganize);
  const threads = useThreadShells(props.showDependencies && !isDraft);
  const capabilities = useServerConfigs().get(props.environmentId)?.environment.capabilities;
  const canOperate = useEnvironmentsWithScope(
    [{ environmentId: props.environmentId }],
    AuthOrchestrationOperateScope,
  ).has(props.environmentId);
  const { setThreadPriority, setThreadLabel, blockThread, unblockThread } = useThreadActions();
  const projectLabels = useProjectGroupLabels(
    scopeProjectRef(props.environmentId, thread?.projectId ?? props.projectId),
  );
  if (!isDraft && thread === null) return null;

  // A draft's priority and labels ride on its launch, which older servers would drop.
  const launchOrganize = !isDraft || capabilities?.threadLaunchOrganize === true;
  const showPriority =
    props.showPriority && capabilities?.threadPriority === true && launchOrganize;
  const showDependencies =
    !isDraft && props.showDependencies && capabilities?.threadBlocking === true;
  const showLabels = props.showLabels && projectLabels.supported;
  const showThreadLabels = showLabels && launchOrganize;
  if (!showPriority && !showDependencies && !showLabels) return null;
  const blocking = showDependencies
    ? threads.filter(
        (other) =>
          other.environmentId === props.environmentId &&
          other.blockedOn?.threadId === props.threadId &&
          other.archivedAt === null,
      )
    : [];
  const priorityGroup = inboxPriorityGroup(
    isDraft ? (draftOrganize?.priority ?? null) : thread?.priority,
  );
  const threadLabels = (isDraft ? draftOrganize?.tags : thread?.tags) ?? NO_LABELS;
  const setPriority = (priority: number | null) => {
    if (props.draftId !== undefined) {
      setDraftThreadOrganize(props.draftId, { priority, tags: threadLabels });
      return;
    }
    void setThreadPriority(ref, priority).then((result) =>
      reportFailure(gt`Failed to set thread priority`, result),
    );
  };
  const setThreadLabels = (labels: ReadonlyArray<string>) => {
    if (props.draftId !== undefined) {
      setDraftThreadOrganize(props.draftId, {
        priority: draftOrganize?.priority ?? null,
        tags: labels,
      });
      return;
    }
    for (const label of threadLabels) {
      if (labels.includes(label)) continue;
      void setThreadLabel(ref, label, false).then((result) =>
        reportFailure(gt`Failed to remove thread label`, result),
      );
    }
    for (const label of labels) {
      if (threadLabels.includes(label)) continue;
      void setThreadLabel(ref, label, true).then((result) =>
        reportFailure(gt`Failed to add thread label`, result),
      );
    }
  };

  return (
    <ThreadDetailsSection
      headingId="thread-details-organize-heading"
      title={gt`Organize`}
      data-thread-organize-panel
    >
      <div className="flex flex-col gap-0.5">
        {showPriority ? (
          <div className={`flex h-8 items-center ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS}`}>
            <RowLabel>{gt`Priority`}</RowLabel>
            <ToggleGroup
              aria-label={gt`Thread priority`}
              className="flex-1 *:flex-1"
              disabled={!canOperate}
              value={[priorityGroup]}
              onValueChange={(next) => {
                const value = next[0];
                if (value !== "high" && value !== "normal" && value !== "low") return;
                setPriority(PRIORITY_BY_GROUP[value]);
              }}
            >
              <Toggle value="high">
                <T context="thread priority">High</T>
              </Toggle>
              <Toggle value="normal">
                <T context="thread priority">Normal</T>
              </Toggle>
              <Toggle value="low">
                <T context="thread priority">Low</T>
              </Toggle>
            </ToggleGroup>
          </div>
        ) : null}

        {showLabels ? (
          <>
            <div
              className={`flex min-h-8 items-center py-0.5 ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS}`}
            >
              <RowLabel>{gt({ context: "labels row" })`Project`}</RowLabel>
              <div className="min-w-0 flex-1">
                <LabelsEditor
                  owner="project"
                  labels={projectLabels.labels}
                  disabled={!projectLabels.canEdit}
                  onChange={(labels) => void projectLabels.setLabels(labels)}
                />
              </div>
            </div>
            {showThreadLabels ? (
              <div
                className={`flex min-h-8 items-center py-0.5 ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS}`}
              >
                <RowLabel>{gt({ context: "labels row" })`Thread`}</RowLabel>
                <div className="min-w-0 flex-1">
                  <LabelsEditor
                    owner="thread"
                    labels={threadLabels}
                    emptyPlaceholder={gt`Same as project`}
                    disabled={!canOperate}
                    onChange={setThreadLabels}
                  />
                </div>
              </div>
            ) : null}
          </>
        ) : null}

        {showDependencies ? (
          <ul className="m-0 flex list-none flex-col p-0">
            {thread?.blockedOn ? (
              <RelatedThreadRow
                environmentId={props.environmentId}
                threadId={thread.blockedOn.threadId}
                hint={thread.blockedOn.until === "settled" ? gt`waits until settled` : gt`waits on`}
                {...(canOperate
                  ? {
                      removeLabel: gt`Stop waiting`,
                      onRemove: () =>
                        void unblockThread(ref).then((result) =>
                          reportFailure(gt`Failed to unblock thread`, result),
                        ),
                    }
                  : {})}
              />
            ) : (
              <li className="flex h-8 items-center">
                <ThreadDetailsControl
                  size="sm"
                  variant="ghost"
                  part="row"
                  tone="muted"
                  disabled={!canOperate}
                  onClick={() =>
                    void requestThreadBlock(ref).then(async (choice) => {
                      if (choice === null) return;
                      reportFailure(
                        gt`Failed to block thread`,
                        await blockThread(ref, ThreadId.make(choice.blockerThreadId), choice.until),
                      );
                    })
                  }
                >
                  <ClockIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-left">
                    <T>Blocked on a thread…</T>
                  </span>
                </ThreadDetailsControl>
              </li>
            )}
            {blocking.map((other) => (
              <RelatedThreadRow
                key={other.id}
                environmentId={props.environmentId}
                threadId={other.id}
                hint={gt`waits on this`}
              />
            ))}
          </ul>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
