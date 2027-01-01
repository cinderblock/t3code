import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { msg, mSource } from "gt-react";

import { type MessageResolver } from "../i18n/messages";
import type { BlockCurrentThreadState } from "../lib/threadBlock";

export type ThreadChipContextMenuAction =
  | "open"
  | "block-finished"
  | "block-settled"
  | "unblock"
  | "copy-thread"
  | "copy-thread-id";

export function buildThreadChipContextMenuItems(
  options: {
    readonly canOperate: boolean;
    readonly blockCurrentThread: Pick<
      BlockCurrentThreadState,
      "canBlockNow" | "canWaitUntilFinished" | "canWaitUntilSettled" | "activeUntil"
    > | null;
  },
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<ThreadChipContextMenuAction>> {
  const block = options.blockCurrentThread;
  const blockDisabled = !options.canOperate || !(block?.canBlockNow ?? false);
  const blockItems: Array<ContextMenuItem<ThreadChipContextMenuAction>> = [];
  if (block !== null) {
    if (block.canWaitUntilFinished) {
      blockItems.push({
        id: "block-finished",
        label: resolve(msg("Block this thread until it finishes")),
        icon: "clock",
        disabled: blockDisabled,
        checked: block.activeUntil === "finished",
        separatorBefore: true,
      });
    }
    if (block.canWaitUntilSettled) {
      blockItems.push({
        id: "block-settled",
        label: resolve(msg("Block this thread until it settles")),
        icon: "clock",
        disabled: blockDisabled,
        checked: block.activeUntil === "settled",
        separatorBefore: blockItems.length === 0,
      });
    }
    if (block.activeUntil !== null) {
      blockItems.push({
        id: "unblock",
        label: resolve(msg("Stop waiting")),
        icon: "clock",
        disabled: !options.canOperate,
        separatorBefore: blockItems.length === 0,
      });
    }
  }
  return [
    {
      id: "open",
      label: resolve(msg("Open thread")),
      icon: "message-square",
    },
    ...blockItems,
    {
      id: "copy-thread",
      label: resolve(msg("Copy thread")),
      icon: "copy",
      separatorBefore: true,
    },
    {
      id: "copy-thread-id",
      label: resolve(msg("Copy thread ID")),
      icon: "hash",
    },
  ];
}
