import {
  scopeBlockerRef,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { inboxPriorityGroup } from "@t3tools/client-runtime/state/thread-inbox";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ClockIcon, Link2Icon, XIcon } from "lucide-react";
import { useRef } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useThreadActions } from "../../hooks/useThreadActions";
import { validBlockUntils, wouldBlockCreateCycle } from "../../lib/threadBlock";
import { cn } from "../../lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  readThreadShell,
  useQuietThreadShells,
  useServerConfigs,
  useThreadShell,
} from "../../state/entities";
import { useEnvironmentsWithScope } from "../../state/session";
import { requestThreadBlock } from "../BlockThreadDialog";
import { LabelsEditor, useProjectGroupLabels } from "../LabelsEditor";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  threadContextDropTargetProps,
  useIsThreadContextDragging,
  useThreadContextDrop,
} from "./threadContextDrag";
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
  readonly onHintClick?: (() => void) | undefined;
  readonly hintTitle?: string | undefined;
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
        {props.hint && !props.onHintClick ? (
          <span className="shrink-0 text-2xs text-muted-foreground">{props.hint}</span>
        ) : null}
      </ThreadDetailsControl>
      {props.hint && props.onHintClick ? (
        <ThreadDetailsControl
          size="xs"
          variant="ghost"
          part="meta"
          tone="muted"
          title={props.hintTitle}
          aria-label={props.hintTitle}
          onClick={props.onHintClick}
        >
          {props.hint}
        </ThreadDetailsControl>
      ) : null}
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
  const threads = useQuietThreadShells();
  const capabilities = useServerConfigs().get(props.environmentId)?.environment.capabilities;
  const canOperate = useEnvironmentsWithScope(
    [{ environmentId: props.environmentId }],
    AuthOrchestrationOperateScope,
  ).has(props.environmentId);
  const { setThreadPriority, setThreadLabel, blockThread, unblockThread } = useThreadActions();
  const projectLabels = useProjectGroupLabels(
    scopeProjectRef(props.environmentId, thread?.projectId ?? props.projectId),
  );
  const blockerShell = useThreadShell(
    !isDraft && thread?.blockedOn ? scopeBlockerRef(props.environmentId, thread.blockedOn) : null,
  );
  const dependenciesDropRef = useRef<HTMLUListElement>(null);
  const isDraggingThread = useIsThreadContextDragging();
  useThreadContextDrop(dependenciesDropRef, props.environmentId, scopedThreadKey(ref), (refs) => {
    if (isDraft || !canOperate) return;
    const currentThread = readThreadShell(ref);
    if (currentThread === null) return;
    const reportDropError = (description: string) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to block thread`,
          description,
        }),
      );
    };
    if (refs.length !== 1) {
      reportDropError(gt`A thread can only wait on one thread at a time.`);
      return;
    }
    const droppedRef = refs[0]!;
    if (droppedRef.environmentId !== props.environmentId) {
      reportDropError(gt`Threads can only wait on another thread in the same environment.`);
      return;
    }
    if (droppedRef.threadId === props.threadId) {
      reportDropError(gt`A thread cannot wait on itself.`);
      return;
    }
    if (currentThread.archivedAt !== null || currentThread.settledOverride === "settled") {
      reportDropError(gt`Settled or archived threads cannot be blocked.`);
      return;
    }
    const nowIso = new Date().toISOString();
    if (!canSnooze(currentThread, { now: nowIso })) {
      reportDropError(
        gt`This thread needs your attention or has a queued message and cannot be blocked right now.`,
      );
      return;
    }
    const droppedThread = readThreadShell(droppedRef);
    if (droppedThread === null) {
      reportDropError(gt`That thread could not be found.`);
      return;
    }
    const { defaultUntil } = validBlockUntils(droppedThread, nowIso);
    if (defaultUntil === null) {
      reportDropError(gt`That thread is already settled or archived.`);
      return;
    }
    if (
      wouldBlockCreateCycle(currentThread.id, droppedThread, (threadId) =>
        readThreadShell(scopeThreadRef(props.environmentId, threadId)),
      )
    ) {
      reportDropError(gt`That thread is already waiting on this one.`);
      return;
    }
    void blockThread(ref, scopeThreadRef(props.environmentId, droppedThread.id), defaultUntil).then(
      (result) => reportFailure(gt`Failed to block thread`, result),
    );
  });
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

  const activeBlock = !isDraft ? (thread?.blockedOn ?? null) : null;
  const nextBlockUntil = activeBlock?.until === "settled" ? "finished" : "settled";
  const canToggleBlockUntil =
    activeBlock !== null &&
    canOperate &&
    blockerShell !== null &&
    (nextBlockUntil === "settled"
      ? blockerShell.archivedAt === null && blockerShell.settledOverride !== "settled"
      : validBlockUntils(blockerShell, activeBlock.blockedAt).canWaitUntilFinished);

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
          <ul
            ref={dependenciesDropRef}
            {...(canOperate ? threadContextDropTargetProps("block") : {})}
            className={cn(
              "m-0 flex list-none flex-col rounded-lg p-0 transition-colors",
              canOperate &&
                isDraggingThread &&
                "bg-accent/20 outline-1 -outline-offset-1 outline-dashed outline-primary/45 data-[thread-context-over]:bg-accent/45 data-[thread-context-over]:outline-solid data-[thread-context-over]:outline-primary/75",
            )}
          >
            {activeBlock ? (
              <RelatedThreadRow
                environmentId={activeBlock.environmentId ?? props.environmentId}
                threadId={activeBlock.threadId}
                hint={
                  activeBlock.unreachableSince !== undefined
                    ? gt`offline`
                    : activeBlock.until === "settled"
                      ? gt`until settled`
                      : gt`until finished`
                }
                {...(canToggleBlockUntil
                  ? {
                      hintTitle:
                        nextBlockUntil === "settled"
                          ? gt`Switch to wait until settled`
                          : gt`Switch to wait until finished`,
                      onHintClick: () =>
                        void blockThread(
                          ref,
                          scopeBlockerRef(props.environmentId, activeBlock),
                          nextBlockUntil,
                        ).then((result) => reportFailure(gt`Failed to block thread`, result)),
                    }
                  : {})}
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
                        await blockThread(
                          ref,
                          choice.blocker,
                          choice.until,
                          choice.continueWhenDone,
                        ),
                      );
                    })
                  }
                >
                  <ClockIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-left">
                    {canOperate && isDraggingThread ? (
                      <T>Drop thread to wait on</T>
                    ) : (
                      <T>Blocked on a thread…</T>
                    )}
                  </span>
                </ThreadDetailsControl>
              </li>
            )}
            {activeBlock && capabilities?.threadBlockContinue === true ? (
              <li>
                <label
                  className={`flex h-8 cursor-pointer items-center justify-between text-xs text-muted-foreground ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS}`}
                >
                  <T>Then tell the agent to continue</T>
                  <Switch
                    size="sm"
                    checked={activeBlock.continueWhenDone !== false}
                    disabled={!canOperate}
                    onCheckedChange={(checked) =>
                      void blockThread(
                        ref,
                        scopeBlockerRef(props.environmentId, activeBlock),
                        activeBlock.until,
                        checked,
                      ).then((result) => reportFailure(gt`Failed to block thread`, result))
                    }
                  />
                </label>
              </li>
            ) : null}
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
