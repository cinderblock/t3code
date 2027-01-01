import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { partitionThreadList } from "./threadList.ts";

function shell(
  id: string,
  snoozedUntil: string | null,
  snoozedAt: string | null = null,
): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-a"),
    title: id,
    updatedAt: "2026-04-10T00:00:00.000Z",
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    snoozedUntil,
    snoozedAt,
  };
  return thread as EnvironmentThreadShell;
}

describe("partitionThreadList", () => {
  it("lists shelved threads apart from settled ones, latest first", () => {
    const at = (day: number) => `2026-04-0${day}T09:00:00.000Z`;
    const settled = (id: string, day: number, shelvedAt: string | null) => ({
      ...shell(id, null),
      settledOverride: "settled" as const,
      settledAt: at(day),
      shelvedAt,
    });
    const partition = partitionThreadList({
      threads: [
        settled("shelved-old", 1, at(1)),
        settled("done", 2, null),
        settled("shelved-new", 3, at(3)),
        // Un-settling leaves the mark behind; it counts only while settled.
        { ...settled("reopened", 4, at(4)), settledOverride: "active" as const, settledAt: null },
      ],
      now: "2026-04-10T12:00:00.000Z",
    });
    const ids = (threads: readonly EnvironmentThreadShell[]) => threads.map((thread) => thread.id);
    expect(ids(partition.shelvedThreads)).toEqual(["shelved-new", "shelved-old"]);
    expect(ids(partition.settledThreads)).toEqual(["done"]);
    expect(ids(partition.activeThreads)).toEqual(["reopened"]);
  });

  it("orders snoozed threads by wake time, missing or invalid wakes first, undated ties in input order", () => {
    const partition = partitionThreadList({
      threads: [
        shell("late", "2026-04-12T09:00:00.000Z"),
        shell("tie-a", "2026-04-11T09:00:00.000Z"),
        shell("invalid", "not a date"),
        shell("early", "2026-04-10T13:00:00.000Z"),
        shell("tie-b", "2026-04-11T09:00:00.000Z"),
        shell("missing", null),
      ],
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "snoozed", thread }),
    });

    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "invalid",
      "missing",
      "early",
      "tie-a",
      "tie-b",
      "late",
    ]);
  });

  it("orders equal wake times by most recently snoozed first", () => {
    const indefinitely = "9999-12-31T23:59:59.000Z";
    const partition = partitionThreadList({
      threads: [
        shell("forever-old", indefinitely, "2026-04-08T09:00:00.000Z"),
        shell("tie-old", "2026-04-11T09:00:00.000Z", "2026-04-09T09:00:00.000Z"),
        shell("forever-new", indefinitely, "2026-04-10T09:00:00.000Z"),
        shell("tie-unknown", "2026-04-11T09:00:00.000Z"),
        shell("tie-new", "2026-04-11T09:00:00.000Z", "2026-04-10T10:00:00.000Z"),
        shell("forever-mid", indefinitely, "2026-04-09T09:00:00.000Z"),
      ],
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "snoozed", thread }),
    });

    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "tie-new",
      "tie-old",
      "tie-unknown",
      "forever-new",
      "forever-mid",
      "forever-old",
    ]);
  });
});
