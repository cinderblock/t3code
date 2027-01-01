import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts/ipc";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  priority: null,
  isSettled: false,
  isShelved: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isBlocked: false,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    shelving: false,
    autoSettleOptOut: true,
    snooze: true,
    blocking: false,
    pinning: true,
    priority: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([
    [1, "priority:high"],
    [null, "priority:normal"],
    [0, "priority:normal"],
    [-1, "priority:low"],
    [4, "priority:high"],
  ] as const)("checks the priority group for priority %s", (priority, expected) => {
    const menu = buildThreadActionMenuItems({ ...baseState, priority });
    const checked = menu
      .find((item) => item.id === "priority")
      ?.children?.filter((child) => child.checked)
      .map((child) => child.id);
    expect(checked).toEqual([expected]);
  });

  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "priority",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "priority",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("offers Shelve beside Settle, and both ways out of the shelf", () => {
    const lifecycle = (state: Partial<ThreadActionMenuState>) =>
      buildThreadActionMenuItems({
        ...baseState,
        supports: { ...baseState.supports, shelving: true },
        ...state,
      }).flatMap(({ id }) => (id === "settle" || id === "unsettle" || id === "shelve" ? [id] : []));
    expect(lifecycle({})).toEqual(["settle", "shelve"]);
    expect(lifecycle({ isSettled: true })).toEqual(["unsettle", "shelve"]);
    expect(lifecycle({ isSettled: true, isShelved: true })).toEqual(["unsettle", "settle"]);
    expect(lifecycle({ supports: baseState.supports })).toEqual(["settle"]);
  });

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "priority",
      "priority:high",
      "priority:normal",
      "priority:low",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });
});
