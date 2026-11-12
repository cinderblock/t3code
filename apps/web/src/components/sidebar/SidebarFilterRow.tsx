import type { ReactNode } from "react";

/**
 * One row of filter chips under the sidebar header. Status (what the filter hides)
 * trails the chips, not inside one, so turning a filter on never widens a chip
 * and rewraps the chips; only the status itself moves to a new line.
 */
export function SidebarFilterRow(props: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly status?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div role="group" aria-label={props.label} className="flex items-start gap-1.5 px-2">
      <span
        aria-hidden
        className="flex h-6 shrink-0 items-center text-sidebar-muted-foreground [&_svg]:size-3.5"
      >
        {props.icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {props.children}
        {props.status ? (
          <span className="ml-auto flex h-6 shrink-0 items-center pl-1 text-2xs tabular-nums">
            {props.status}
          </span>
        ) : null}
      </div>
    </div>
  );
}
