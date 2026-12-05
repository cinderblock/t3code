import { describe, expect, it } from "@effect/vitest";
import type { UsageRecord } from "@t3tools/provider-core/server/usage";

import { makeUsageAttributionIndex, type UsageAttributionRows } from "./UsageAttributionSource.ts";
import { UsageAggregator } from "./usageAggregation.ts";

const AT = (iso: string) => Date.parse(iso);

function record(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    provider: "claude",
    timestampMs: AT("2026-08-07T10:00:00.000Z"),
    model: "claude-fable-5",
    sessionId: "session-a",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: null,
    ...overrides,
  };
}

const rows: UsageAttributionRows = {
  sessions: [
    { native_id: "session-a", thread_id: "thread-a" },
    { native_id: "session-orphan", thread_id: "thread-gone" },
  ],
  threads: [{ thread_id: "thread-a", project_id: "project-app" }],
  projects: [
    {
      project_id: "project-repo",
      title: "repo",
      workspace_root: "C:\\Users\\me\\git\\repo",
      deleted_at: null,
    },
    {
      project_id: "project-app",
      title: "app",
      workspace_root: "C:\\Users\\me\\git\\repo\\apps\\app\\",
      deleted_at: null,
    },
    {
      project_id: "project-old",
      title: "old",
      workspace_root: "C:\\Users\\me\\git\\old",
      deleted_at: "2026-08-01T00:00:00.000Z",
    },
  ],
  scheduledRuns: [
    {
      thread_id: "thread-a",
      requested_at: "2026-08-07T09:00:00.000Z",
      completed_at: "2026-08-07T09:30:00.000Z",
      task_id: "scheduled-task:nightly",
    },
    {
      thread_id: "thread-a",
      requested_at: "2026-08-07T11:00:00.000Z",
      completed_at: null,
      task_id: "scheduled-task:gone",
    },
  ],
  tasks: [{ task_id: "scheduled-task:nightly", title: "Nightly", project_id: "project-app" }],
};

describe("makeUsageAttributionIndex", () => {
  const index = makeUsageAttributionIndex(rows, "win32");

  it("attributes a T3 session to its thread's project, and to a task only while its run ran", () => {
    expect(index.attribute(record())).toEqual({ projectId: "project-app" });
    expect(index.attribute(record({ timestampMs: AT("2026-08-07T09:10:00.000Z") }))).toEqual({
      projectId: "project-app",
      scheduledTaskId: "scheduled-task:nightly",
    });
    // A run still going has no end yet.
    expect(index.attribute(record({ timestampMs: AT("2026-08-08T00:00:00.000Z") }))).toEqual({
      projectId: "project-app",
      scheduledTaskId: "scheduled-task:gone",
    });
  });

  it("falls back to the working directory, matching the deepest project root", () => {
    const outside = (cwd: string) => index.attribute(record({ sessionId: "cli", cwd }));
    expect(outside("c:/users/me/git/repo/apps/app/src")).toEqual({ projectId: "project-app" });
    expect(outside("C:\\Users\\me\\git\\repo")).toEqual({ projectId: "project-repo" });
    expect(outside("C:\\Users\\me\\git\\repository")).toEqual({
      cwd: "C:\\Users\\me\\git\\repository",
    });
    expect(outside("C:\\Users\\me\\git\\old\\x")).toEqual({ projectId: "project-old" });
    // A session whose thread is unknown still uses its directory.
    expect(
      index.attribute(record({ sessionId: "session-orphan", cwd: "C:\\Users\\me\\git\\repo" })),
    ).toEqual({ projectId: "project-repo" });
    expect(index.attribute(record({ sessionId: "cli" }))).toEqual({});
  });

  it("matches paths case-sensitively on Linux", () => {
    const linux = makeUsageAttributionIndex(
      {
        ...rows,
        projects: [
          { project_id: "p", title: "p", workspace_root: "/home/me/Repo", deleted_at: null },
        ],
      },
      "linux",
    );
    expect(linux.attribute(record({ sessionId: "cli", cwd: "/home/me/repo" }))).toEqual({
      cwd: "/home/me/repo",
    });
    expect(linux.attribute(record({ sessionId: "cli", cwd: "/home/me/Repo/src" }))).toEqual({
      projectId: "p",
    });
  });

  it("labels the projects and tasks buckets reference, including a task's project", () => {
    const base = {
      day: "2026-08-07",
      provider: "claude",
      totalTokens: 1,
      costUsd: 0,
      records: 1,
    } as const;
    const labels = index.labels([
      { ...base, day: base.day as never, projectId: "project-old" as never },
      { ...base, day: base.day as never, scheduledTaskId: "scheduled-task:nightly" as never },
      { ...base, day: base.day as never, scheduledTaskId: "scheduled-task:gone" as never },
    ]);
    expect(labels.scheduledTasks).toEqual([
      { id: "scheduled-task:nightly", title: "Nightly", projectId: "project-app" },
    ]);
    expect(labels.projects).toEqual([
      {
        id: "project-old",
        title: "old",
        workspaceRoot: "C:\\Users\\me\\git\\old",
        deleted: true,
      },
      {
        id: "project-app",
        title: "app",
        workspaceRoot: "C:\\Users\\me\\git\\repo\\apps\\app\\",
      },
    ]);
  });
});

describe("UsageAggregator attribution", () => {
  it("splits usage by attribution and counts a deduplicated message once", () => {
    const index = makeUsageAttributionIndex(rows, "win32");
    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      rates: new Map(),
      attribute: index.attribute,
    });
    aggregator.add(record({ dedupeKey: "msg_1:" }));
    aggregator.add(record({ dedupeKey: "msg_1:" }));
    aggregator.add(record({ timestampMs: AT("2026-08-07T09:10:00.000Z") }));
    aggregator.add(record({ sessionId: "cli", cwd: "/tmp/scratch" }));

    const { attributionBuckets } = aggregator.finish();
    expect(
      attributionBuckets.toSorted((a, b) =>
        JSON.stringify([a.projectId, a.scheduledTaskId, a.cwd]).localeCompare(
          JSON.stringify([b.projectId, b.scheduledTaskId, b.cwd]),
        ),
      ),
    ).toEqual([
      expect.objectContaining({
        projectId: "project-app",
        scheduledTaskId: "scheduled-task:nightly",
        totalTokens: 1160,
      }),
      expect.objectContaining({ projectId: "project-app", totalTokens: 1160, records: 1 }),
      expect.objectContaining({ cwd: "/tmp/scratch", totalTokens: 1160 }),
    ]);
  });
});
