import { EyeIcon, EyeOffIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "./ui/button";

/** Settings shows only on the highlighted row; the pin keeps the far-right column. */
export function ProjectRowActions(props: {
  readonly settings?: ReactNode;
  readonly hide?: ReactNode;
  readonly pin?: ReactNode;
}) {
  return (
    <span className="ml-auto flex shrink-0 items-center pointer-coarse:gap-1">
      {props.settings ? (
        <span className="flex pointer-fine:invisible pointer-fine:in-data-highlighted:visible">
          {props.settings}
        </span>
      ) : null}
      {props.hide}
      {props.pin ?? <span className="size-7 sm:size-6" />}
    </span>
  );
}

/**
 * Hide toggle for a project row. A hidden project always shows it, so the way back
 * is in sight; a shown one offers it on the highlighted row. Keyboard users get
 * Alt+Enter from the list that hosts it, so the button stays out of the tab order.
 */
export function ProjectHideButton(props: {
  readonly hidden: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <span
      className={cn(
        "group/hide flex",
        !props.hidden && "opacity-0 in-data-highlighted:opacity-100 pointer-coarse:opacity-100",
      )}
    >
      <Button
        size="icon-xs"
        variant="ghost-muted"
        tabIndex={-1}
        aria-hidden="true"
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          props.onToggle();
        }}
      >
        {props.hidden ? (
          <>
            <EyeOffIcon className="size-3.5 group-hover/hide:hidden" />
            <EyeIcon className="hidden size-3.5 group-hover/hide:block" />
          </>
        ) : (
          <EyeOffIcon className="size-3.5" />
        )}
      </Button>
    </span>
  );
}
