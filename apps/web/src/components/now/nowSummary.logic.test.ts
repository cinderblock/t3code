import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import { buildNowSummary, type NowSection } from "./nowSummary.logic";

const environmentId = EnvironmentId.make("environment-test");
const NOW = "2026-03-09T12:00:00.000Z";
const VISITED = "2026-03-09T10:30:00.000Z";

const runtime = (
  status: "running" | "idle" | "failed" | "completed",
  updatedAt = "2026-03-09T11:00:00.000Z",
) => ({
  status,
  activeRunId: status === "running" ? RunId.make("run-active") : null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: null,
  updatedAt,
});

const finishedRun = (status: "completed" | "failed", completedAt: string) => ({
  runId: RunId.make(`run-${completedAt}`),
  status,
  assistantMessageId: null,
  requestedAt: "2026-03-09T10:00:00.000Z",
  startedAt: "2026-03-09T10:00:00.000Z",
  completedAt,
});

function thread(id: string, overrides: ThreadFixtureOverrides = {}) {
  return makeThreadFixture({
    id: ThreadId.make(id),
    environmentId,
    projectId: ProjectId.make("project-work"),
    title: id,
    lastVisitedAt: VISITED,
    // A finished run leaves the runtime at the run's status; the fixture's default is idle (parked).
    ...(overrides.latestRun
      ? { runtime: runtime(overrides.latestRun.status === "failed" ? "failed" : "completed") }
      : {}),
    ...overrides,
  });
}

const projects = [
  { environmentId, id: "project-work", labels: ["work"] },
  { environmentId, id: "project-home", labels: ["personal"] },
];

function summarize(
  threads: ReturnType<typeof thread>[],
  options: { label?: string | null; local?: Record<string, string> } = {},
) {
  return buildNowSummary({
    threads,
    projects,
    delegatedUnderParent: new Set(),
    localLastVisitedAt: options.local ?? {},
    label: options.label ?? null,
    now: NOW,
  });
}

function placements(summary: ReturnType<typeof summarize>) {
  return Object.fromEntries(
    (
      Object.entries(summary.sections) as [
        NowSection,
        ReadonlyArray<{ thread: { title: string }; reason: string }>,
      ][]
    ).map(([section, entries]) => [
      section,
      entries.map((entry) => `${entry.thread.title}:${entry.reason}`),
    ]),
  );
}

describe("buildNowSummary", () => {
  it("sorts each thread into what the user should look at", () => {
    const summary = summarize([
      thread("approval", { hasPendingApprovals: true, runtime: runtime("running") }),
      thread("question", {
        hasPendingUserInput: true,
        pendingUserInputAt: "2026-03-09T11:10:00.000Z",
      }),
      thread("guest", { pendingGuestMessageCount: 1 }),
      thread("plan", {
        interactionMode: "plan",
        hasActionableProposedPlan: true,
        latestRun: finishedRun("completed", "2026-03-09T11:20:00.000Z"),
      }),
      thread("running", { runtime: runtime("running") }),
      thread("blocked", {
        blockedOn: {
          threadId: ThreadId.make("approval"),
          until: "finished",
          blockedAt: "2026-03-09T11:00:00.000Z",
        },
      }),
      thread("snoozed", { snoozedUntil: "2026-03-09T13:00:00.000Z", snoozedAt: VISITED }),
      thread("done", { latestRun: finishedRun("completed", "2026-03-09T11:30:00.000Z") }),
      thread("failed", {
        runtime: runtime("failed"),
        latestRun: finishedRun("failed", "2026-03-09T11:40:00.000Z"),
      }),
      thread("woke", { snoozedUntil: "2026-03-09T11:50:00.000Z", snoozedAt: VISITED }),
      thread("read", { latestRun: finishedRun("completed", "2026-03-09T10:00:00.000Z") }),
      thread("settled", {
        settledOverride: "settled",
        latestRun: finishedRun("completed", "2026-03-09T11:30:00.000Z"),
      }),
      thread("settled-asking", { settledOverride: "settled", hasPendingApprovals: true }),
      thread("archived", {
        archivedAt: "2026-03-09T11:00:00.000Z",
        hasPendingApprovals: true,
      }),
    ]);

    const placed = placements(summary);
    expect(placed["needs-you"]?.toSorted()).toEqual([
      "approval:approval",
      "guest:guest",
      "plan:plan",
      "question:question",
      "settled-asking:approval",
    ]);
    expect({ ...placed, "needs-you": undefined }).toEqual({
      "needs-you": undefined,
      unread: ["woke:woke", "failed:failed", "done:done"],
      working: ["running:working"],
      waiting: ["blocked:waiting"],
      snoozed: ["snoozed:snoozed"],
    });
    expect(summary.attention).toBe(8);
  });

  it("puts high priority first, then the longest wait", () => {
    const summary = summarize([
      thread("recent", {
        hasPendingUserInput: true,
        pendingUserInputAt: "2026-03-09T11:50:00.000Z",
      }),
      thread("old", { hasPendingUserInput: true, pendingUserInputAt: "2026-03-09T11:00:00.000Z" }),
      thread("urgent", {
        priority: 1,
        hasPendingUserInput: true,
        pendingUserInputAt: "2026-03-09T11:55:00.000Z",
      }),
      thread("later", {
        priority: -1,
        hasPendingUserInput: true,
        pendingUserInputAt: "2026-03-09T10:00:00.000Z",
      }),
    ]);
    expect(summary.sections["needs-you"].map((entry) => entry.thread.title)).toEqual([
      "urgent",
      "old",
      "recent",
      "later",
    ]);
  });

  it("filters by label, with a thread's own labels replacing its project's", () => {
    const threads = [
      thread("work-ask", { hasPendingApprovals: true }),
      thread("home-ask", { projectId: ProjectId.make("project-home"), hasPendingApprovals: true }),
      thread("errand-in-work", { tags: ["personal"], hasPendingUserInput: true }),
      thread("work-running", { runtime: runtime("running") }),
    ];

    const personal = summarize(threads, { label: "personal" });
    expect(personal.sections["needs-you"].map((entry) => entry.thread.title).toSorted()).toEqual([
      "errand-in-work",
      "home-ask",
    ]);
    expect(personal.sections.working).toEqual([]);
    expect(personal.attention).toBe(2);
    // Chips count every thread, whichever label is picked.
    expect(personal.labels).toEqual([
      { label: "personal", attention: 2 },
      { label: "work", attention: 1 },
    ]);
  });

  it("uses the local visit watermark when the server does not track visits", () => {
    const { lastVisitedAt: _serverVisit, ...done } = thread("done", {
      latestRun: finishedRun("completed", "2026-03-09T11:30:00.000Z"),
    });
    const key = `${environmentId}:done`;
    expect(
      summarize([done], { local: { [key]: "2026-03-09T11:00:00.000Z" } }).sections.unread,
    ).toHaveLength(1);
    expect(
      summarize([done], { local: { [key]: "2026-03-09T11:45:00.000Z" } }).sections.unread,
    ).toHaveLength(0);
  });
});
