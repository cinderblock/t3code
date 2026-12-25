import {
  THREAD_ACTIVITY_DIRECTIONS,
  THREAD_ACTIVITY_RANGES,
  type ThreadActivityDirection,
  type ThreadActivityRange,
} from "@t3tools/client-runtime/state/thread-search";
import { useGT, useMessages } from "gt-react";

import { cn } from "~/lib/utils";
import { Toggle, ToggleGroup } from "./ui/toggle-group";

/** Limits the palette to threads active within a period, or not since it. */
export function CommandPaletteThreadRange(props: {
  readonly range: ThreadActivityRange;
  readonly direction: ThreadActivityDirection;
  readonly onRangeChange: (range: ThreadActivityRange) => void;
  readonly onDirectionChange: (direction: ThreadActivityDirection) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <div
      className="flex flex-wrap gap-2 px-(--command-content-inset) pb-2"
      // Keeps typing in the search input after a click.
      onMouseDown={(event) => event.preventDefault()}
    >
      {/* Dimmed while it changes nothing, but still pickable ahead of a period. */}
      <div className={cn(props.range === "any" && "opacity-64")}>
        <ToggleGroup
          aria-label={gt`Within or older than`}
          value={[props.direction]}
          onValueChange={([value]) => {
            const next = THREAD_ACTIVITY_DIRECTIONS.find((direction) => direction.value === value);
            if (next) props.onDirectionChange(next.value);
          }}
        >
          {THREAD_ACTIVITY_DIRECTIONS.map((direction) => (
            <Toggle key={direction.value} value={direction.value}>
              {messages(direction.label)}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      <ToggleGroup
        aria-label={gt`Thread activity`}
        value={[props.range]}
        onValueChange={([value]) => {
          const next = THREAD_ACTIVITY_RANGES.find((range) => range.value === value);
          if (next) props.onRangeChange(next.value);
        }}
      >
        {THREAD_ACTIVITY_RANGES.map((range) => (
          <Toggle key={range.value} value={range.value}>
            {messages(range.label)}
          </Toggle>
        ))}
      </ToggleGroup>
    </div>
  );
}
