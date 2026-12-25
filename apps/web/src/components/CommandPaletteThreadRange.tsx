import {
  THREAD_ACTIVITY_RANGES,
  type ThreadActivityRange,
} from "@t3tools/client-runtime/state/thread-search";
import { useGT, useMessages } from "gt-react";

import { Toggle, ToggleGroup } from "./ui/toggle-group";

/** Limits the palette to threads active in a time range. */
export function CommandPaletteThreadRange(props: {
  readonly range: ThreadActivityRange;
  readonly onRangeChange: (range: ThreadActivityRange) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <div className="px-(--command-content-inset) pb-2">
      <ToggleGroup
        aria-label={gt`Thread activity`}
        value={[props.range]}
        // Keeps typing in the search input after a click.
        onMouseDown={(event) => event.preventDefault()}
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
