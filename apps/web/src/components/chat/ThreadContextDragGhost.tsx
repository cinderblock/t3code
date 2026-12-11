import { T, Var } from "gt-react";
import { ClockIcon, MessagesSquareIcon } from "lucide-react";
import { createPortal } from "react-dom";

import { textDirection } from "~/textDirection";

import { useThreadContextDragGhost } from "./threadContextDrag";

export function ThreadContextDragGhost() {
  const ghost = useThreadContextDragGhost();
  if (ghost === null) return null;
  const isBlockDrop = ghost.overKind === "block";
  return createPortal(
    <div
      aria-hidden="true"
      className="pointer-events-none fixed left-0 top-0 z-[100] flex max-w-72 items-center gap-2 rounded-lg border bg-popover px-3 py-2 text-sm shadow-lg"
      style={{ transform: `translate(${ghost.x + 12}px, ${ghost.y + 12}px)` }}
    >
      {isBlockDrop ? (
        <ClockIcon className="size-4 shrink-0 text-secondary-label" />
      ) : (
        <MessagesSquareIcon className="size-4 shrink-0 text-secondary-label" />
      )}
      <span className="truncate" dir={isBlockDrop ? undefined : textDirection(ghost.title)}>
        {isBlockDrop ? (
          ghost.count === 1 ? (
            <T>
              Wait on <Var>{ghost.title}</Var>
            </T>
          ) : (
            <T>Drop one thread to wait on</T>
          )
        ) : (
          ghost.title
        )}
      </span>
      {!isBlockDrop && ghost.count > 1 ? (
        <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs text-secondary-label">
          +{ghost.count - 1}
        </span>
      ) : null}
    </div>,
    document.body,
  );
}
