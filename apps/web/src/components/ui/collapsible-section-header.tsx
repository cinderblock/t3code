import type { ComponentProps, ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "../../lib/utils";

const shelfTones = {
  muted: {
    label: "text-sidebar-foreground/85 hover:text-sidebar-foreground",
    line: "bg-sidebar-foreground/15 group-hover/section-header:bg-sidebar-foreground/25",
  },
  emphasized: {
    label: "text-sidebar-foreground",
    line: "bg-sidebar-foreground/30",
  },
  accent: {
    label: "text-primary",
    line: "bg-primary/50",
  },
} as const;

const panelTones = {
  muted: { label: "text-sidebar-muted-foreground", line: "bg-sidebar-border/50" },
  emphasized: { label: "text-sidebar-foreground/80", line: "bg-sidebar-foreground/25" },
  accent: { label: "text-primary", line: "bg-primary/50" },
} as const;

export function CollapsibleSectionHeader({
  children,
  expanded,
  tone = "muted",
  variant = "default",
  accessory,
  ...buttonProps
}: Omit<ComponentProps<"button">, "className" | "style" | "aria-expanded"> & {
  expanded?: boolean | undefined;
  tone?: keyof typeof shelfTones;
  variant?: "default" | "panel";
  accessory?: ReactNode;
}) {
  const isPanel = variant === "panel";
  const palette = isPanel ? panelTones[tone] : shelfTones[tone];
  const className = cn(
    "group/section-header flex h-8 w-full items-center gap-2 rounded-md text-left text-xs transition-colors",
    expanded !== undefined
      ? "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      : "select-none",
    isPanel ? "ps-2 pe-2.5 font-medium" : "px-2 font-semibold",
    !isPanel && expanded !== undefined && "hover:bg-sidebar-row-hover",
    palette.label,
  );
  const content = (
    <>
      <span className="min-w-0 truncate">{children}</span>
      <span
        aria-hidden
        // Panel headers with trailing metadata drop their rule so it doesn't read as a leader.
        className={cn(
          "h-px min-w-2 flex-1 transition-colors",
          palette.line,
          isPanel && accessory && "invisible",
        )}
      />
      {accessory}
      {expanded !== undefined ? (
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
        />
      ) : null}
    </>
  );
  if (expanded === undefined) {
    return <div className={className}>{content}</div>;
  }
  return (
    <button {...buttonProps} type="button" aria-expanded={expanded} className={className}>
      {content}
    </button>
  );
}

export function SectionHeaderCount({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-current/10 px-1.5 text-2xs font-medium leading-none tabular-nums">
      {children}
    </span>
  );
}

export function SectionHeaderStatus({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 text-3xs leading-none text-destructive-foreground">{children}</span>
  );
}
