import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";
import { msg, useGT, useMessages } from "gt-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "~/contextMenuSource";
import { configuredHostedAppUrl } from "~/hostedPairing";
import { useBlockThreadActions } from "~/hooks/useBlockThreadActions";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useClientSettings } from "~/hooks/useSettings";
import { copyThreadReference } from "~/lib/copyThreadReference";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { useProjectIconFallbacks } from "~/state/projects";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { resolveBlockCurrentThreadState } from "~/lib/threadBlock";
import { readLocalApi } from "~/localApi";
import { readEnvironmentSupportsBlocking, readThreadShell, useProject } from "~/state/entities";
import { textDirection } from "~/textDirection";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { buildThreadRouteParams, resolveThreadRouteRef } from "~/threadRoutes";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";
import { ThreadChipHoverCard } from "./ThreadChipHoverCard";
import { ThreadHoverCardPopup } from "./ThreadHoverCard";
import { buildThreadChipContextMenuItems } from "./threadChipContextMenu.logic";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Tooltip, TooltipTrigger } from "./ui/tooltip";

const selectShellTitle = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.title.trim();
const selectShellProjectId = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.projectId;

export function ThreadContextChip(props: {
  record: Pick<ThreadContextRecord, "environmentId" | "threadId" | "title">;
  /** The thread containing this chip, if known (e.g. a side chat or message pane). */
  hostThreadRef?: ScopedThreadRef | undefined;
  projectId?: ProjectId | null;
  copyMarkdown?: string;
  unreadable?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, threadId } = props.record;
  const threadRef = scopeThreadRef(environmentId, threadId);
  const shellAtom = environmentThreadShells.quietThreadShellAtom(threadRef);
  const shellTitle = useAtomValue(shellAtom, selectShellTitle);
  const shellProjectId = useAtomValue(shellAtom, selectShellProjectId);
  const lookup = useEnvironmentQuery(
    shellTitle === null && props.projectId === undefined
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId,
          input: { threadIds: [threadId] },
        })
      : null,
  );
  const metadata = lookup.data?.[threadId];
  const projectId = shellProjectId ?? props.projectId ?? metadata?.projectId;
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const iconFallbacks = useProjectIconFallbacks(project, groupingSettings);
  const title = shellTitle || metadata?.title.trim() || props.record.title;
  const navigate = useNavigate();
  const router = useRouter();
  const { blockThread, unblockThread } = useBlockThreadActions();

  const view = useOwnerWindow();

  const openTargetThread = () => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(
        resolveThreadOpenRoute(threadRef, readThreadShell(threadRef), view !== window),
      ),
    });
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    const position = { x: event.clientX, y: event.clientY };
    const source = contextMenuSourceOf(event);
    const routeParams = router.state.matches[router.state.matches.length - 1]?.params ?? {};
    const hostThreadRef = props.hostThreadRef ?? resolveThreadRouteRef(routeParams);
    const hostThread = hostThreadRef ? readThreadShell(hostThreadRef) : null;
    const candidateBlocker = readThreadShell(threadRef);
    const blockCurrentThread =
      hostThreadRef === null
        ? null
        : resolveBlockCurrentThreadState({
            currentThread: hostThread,
            candidateBlocker,
            nowIso: new Date().toISOString(),
            supportsBlocking: readEnvironmentSupportsBlocking(hostThreadRef.environmentId),
            lookupThread: (id) => readThreadShell(scopeThreadRef(hostThreadRef.environmentId, id)),
          });
    const canOperate =
      hostThreadRef !== null &&
      readEnvironmentScope(hostThreadRef.environmentId, AuthOrchestrationOperateScope);
    const items = buildThreadChipContextMenuItems({ canOperate, blockCurrentThread });

    void (async () => {
      const clicked = await settlePromise(() => api.contextMenu.show(items, position, source));
      if (clicked._tag === "Failure" || clicked.value === null) return;
      switch (clicked.value) {
        case "open":
          openTargetThread();
          return;
        case "block-finished":
        case "block-settled": {
          if (hostThreadRef === null) return;
          const until = clicked.value === "block-settled" ? "settled" : "finished";
          const result = await blockThread(hostThreadRef, threadRef, until);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: messages(msg("Failed to block thread")),
                description:
                  thrownErrorMessage(error, messages) ?? messages(msg("An error occurred.")),
              }),
            );
          }
          return;
        }
        case "unblock": {
          if (hostThreadRef === null) return;
          const result = await unblockThread(hostThreadRef);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: messages(msg("Failed to unblock thread")),
                description:
                  thrownErrorMessage(error, messages) ?? messages(msg("An error occurred.")),
              }),
            );
          }
          return;
        }
        case "copy-thread":
          void copyThreadReference(
            threadChipCopyTarget(threadRef, title, configuredHostedAppUrl(), messages),
          );
          return;
        case "copy-thread-id": {
          const copied = await settlePromise(() => writeTextToClipboard(threadId));
          if (copied._tag === "Failure") {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: messages(msg("Failed to copy thread ID")),
                description:
                  thrownErrorMessage(squashAtomCommandFailure(copied), messages) ??
                  messages(msg("An error occurred.")),
              }),
            );
          }
          return;
        }
      }
    })();
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="thread"
            {...(props.unreadable ? { state: "invalid" as const } : {})}
            render={
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId }}
                onClick={(event) => {
                  const shell = readThreadShell(threadRef);
                  if (shell?.lineage.sideChat !== true || event.button !== 0) return;
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  // A side chat opens as a tab beside its parent, not as its own page.
                  event.preventDefault();
                  openTargetThread();
                }}
                onKeyDown={openContextMenuFromKeyboard}
                onContextMenu={handleContextMenu}
                draggable={false}
              />
            }
            aria-label={gt`Thread, ${{ title }}`}
            data-markdown-copy={props.copyMarkdown}
            className="no-underline"
          >
            {project ? (
              <ProjectFavicon
                project={project}
                fallbackProjects={iconFallbacks}
                className="size-[1em] self-center"
              />
            ) : (
              <MessagesSquareIcon />
            )}
            <ContextChipLabel dir={textDirection(title)}>{title}</ContextChipLabel>
          </ContextChip>
        }
      />
      <ThreadHoverCardPopup side="top">
        <ThreadChipHoverCard
          threadRef={threadRef}
          title={title}
          project={project}
          iconFallbacks={iconFallbacks}
          unreadable={props.unreadable === true}
        />
      </ThreadHoverCardPopup>
    </Tooltip>
  );
}
