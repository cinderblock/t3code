import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import {
  AuthOrchestrationOperateScope,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadContextRecord,
} from "@t3tools/contracts";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";
import { msg, useGT } from "gt-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "~/contextMenuSource";
import { configuredHostedAppUrl } from "~/hostedPairing";
import { useBlockThreadActions } from "~/hooks/useBlockThreadActions";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { m } from "~/i18n/messages";
import { copyThreadReference } from "~/lib/copyThreadReference";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { resolveBlockCurrentThreadState } from "~/lib/threadBlock";
import { readLocalApi } from "~/localApi";
import {
  readEnvironmentSupportsBlocking,
  readThreadShell,
  useProject,
  useThreadShell,
} from "~/state/entities";
import { textDirection } from "~/textDirection";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope } from "~/state/session";
import { buildThreadRouteParams, resolveThreadRouteRef } from "~/threadRoutes";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";
import { ThreadChipHoverCard } from "./ThreadChipHoverCard";
import { ThreadHoverCardPopup } from "./ThreadHoverCard";
import { buildThreadChipContextMenuItems } from "./threadChipContextMenu.logic";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Tooltip, TooltipTrigger } from "./ui/tooltip";

export function ThreadContextChip(props: {
  record: Pick<ThreadContextRecord, "environmentId" | "threadId" | "title">;
  /** The thread containing this chip, if known (e.g. a side chat or message pane). */
  hostThreadRef?: ScopedThreadRef | undefined;
  projectId?: ProjectId | null;
  copyMarkdown?: string;
  unreadable?: boolean;
}) {
  const gt = useGT();
  const { environmentId, threadId } = props.record;
  const targetRef = scopeThreadRef(environmentId, threadId);
  const shell = useThreadShell(targetRef);
  const lookup = useEnvironmentQuery(
    shell === null && props.projectId === undefined
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId,
          input: { threadIds: [threadId] },
        })
      : null,
  );
  const metadata = lookup.data?.[threadId];
  const projectId = shell?.projectId ?? props.projectId ?? metadata?.projectId;
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const title = shell?.title?.trim() || metadata?.title.trim() || props.record.title;
  const navigate = useNavigate();
  const router = useRouter();
  const { blockThread, unblockThread } = useBlockThreadActions();

  const openTargetThread = () => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(resolveThreadOpenRoute(targetRef, shell)),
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
    const candidateBlocker = shell ?? readThreadShell(targetRef);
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
          const result = await blockThread(hostThreadRef, targetRef, until);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: m(msg("Failed to block thread")),
                description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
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
                title: m(msg("Failed to unblock thread")),
                description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
              }),
            );
          }
          return;
        }
        case "copy-thread":
          void copyThreadReference(
            threadChipCopyTarget(targetRef, title, configuredHostedAppUrl(), m),
          );
          return;
        case "copy-thread-id": {
          const copied = await settlePromise(() => writeTextToClipboard(threadId));
          if (copied._tag === "Failure") {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: m(msg("Failed to copy thread ID")),
                description:
                  thrownErrorMessage(squashAtomCommandFailure(copied), m) ??
                  m(msg("An error occurred.")),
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
              <ProjectFavicon project={project} className="size-[1em] self-center" />
            ) : (
              <MessagesSquareIcon />
            )}
            <ContextChipLabel dir={textDirection(title)}>{title}</ContextChipLabel>
          </ContextChip>
        }
      />
      <ThreadHoverCardPopup side="top">
        <ThreadChipHoverCard
          title={title}
          project={project}
          shell={shell}
          unreadable={props.unreadable === true}
        />
      </ThreadHoverCardPopup>
    </Tooltip>
  );
}
