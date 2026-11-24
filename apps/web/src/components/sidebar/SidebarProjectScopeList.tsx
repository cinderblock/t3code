import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { type ReactNode, type RefObject, useState } from "react";

import { useLegendListRef } from "~/hooks/useLegendListRef";
import { cn } from "~/lib/utils";
import { ComboboxListVirtualized } from "../ui/combobox";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";

/** Virtualized so opening the menu mounts only the visible rows, not every project's actions. */
export function SidebarProjectScopeList<T extends { readonly value: string }>(props: {
  readonly listRef: RefObject<LegendListRef | null>;
  readonly items: ReadonlyArray<T>;
  /** Opens scrolled to this row; Base UI highlights the selection but cannot reveal an unmounted row. */
  readonly initialIndex: number;
  readonly renderItem: (item: T, index: number) => ReactNode;
}) {
  const { listRef } = props;
  const [scrollFade, setScrollFade] = useState({ top: false, bottom: false });
  const updateScrollFade = () => {
    const metrics = listRef.current?.getState();
    if (!metrics) return;
    const top = !metrics.isAtStart;
    const bottom = !metrics.isAtEnd;
    setScrollFade((current) =>
      current.top === top && current.bottom === bottom ? current : { top, bottom },
    );
  };
  const scrollRef = useLegendListRef(listRef, updateScrollFade);

  return (
    <div className="relative flex min-h-0 w-full max-h-72 flex-1 flex-col overflow-hidden">
      <ComboboxListVirtualized
        aria-multiselectable
        className="flex size-full min-h-0 min-w-0 flex-col"
      >
        <LegendList<T>
          ref={scrollRef}
          data={props.items}
          initialScrollIndex={{ index: props.initialIndex, viewPosition: 0.5 }}
          keyExtractor={(item) => item.value}
          renderItem={({ item, index }) => props.renderItem(item, index)}
          extraData={props.renderItem}
          estimatedItemSize={28}
          drawDistance={336}
          onScroll={updateScrollFade}
          onLayout={updateScrollFade}
          onReady={updateScrollFade}
          className={cn(
            "min-h-0 max-h-72 scrollbar-gutter-stable overflow-x-hidden overscroll-y-contain ps-1 pe-0 py-1",
            getVirtualizedScrollFadeClassName(scrollFade),
          )}
        />
      </ComboboxListVirtualized>
    </div>
  );
}
